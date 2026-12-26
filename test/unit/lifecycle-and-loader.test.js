'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const acorn = require('../../packages/sdk/dist/acorn.cjs');

const { planAddonExecution } = require('../../src/core/lifecycle-coordinator');
const {
  isAllowedRendererUrl,
  buildHostLoaderScriptSource,
} = require('../../src/adapters/electron/host-loader-builder');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { snapshotPluginBundleInMemory, snapshotRendererBundleInMemory } = require('../../src/runtime/main/trust-verifier');
const V4_BUNDLE_SPEC = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };

const KERNEL_BUNDLE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
const PRELOAD_BRIDGE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'preload', 'preload-bridge.cjs');

function createIsolatedWorldProcess({ url = 'http://127.0.0.1:4173/home', anchors = {}, initTc025 = false } = {}) {
  const procDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-child-w998-'));
  const procFile = path.join(procDir, 'world998-proc.cjs');
  const procSrc = [
    "'use strict';",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const { types } = require('node:util');",
    "const { webcrypto } = require('node:crypto');",
    `const acorn = require(${JSON.stringify(path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'dist', 'acorn.cjs'))});`,
    'const _OrigPromiseThen = Function.prototype.call.bind(Promise.prototype.then);',
    'const _JSONStringify = JSON.stringify;',
    'const _JSONParse = JSON.parse;',
    'const _ObjectCreate = Object.create;',
    'const _ArrayFrom = Array.from;',
    'const _ArrayPrototypeMap = Function.prototype.call.bind(Array.prototype.map);',
    'const _ArrayPrototypeSlice = Function.prototype.call.bind(Array.prototype.slice);',
    'const _String = String;',
    'const unhandled = [];',
    "process.on('unhandledRejection', (reason) => {",
    '  unhandled.push(reason && reason.message ? _String(reason.message) : _String(reason));',
    '});',
    'let seq = 0;',
    'function runChunk(code, envCtx) {',
    '  const trimmed = _String(code || "").trim();',
    '  let body = code;',
    '  if ((trimmed.startsWith("(() =>") || trimmed.startsWith("(async () =>") || trimmed.startsWith("(function")) && (trimmed.endsWith("})()") || trimmed.endsWith("})();"))) {',
    '    body = "return (\\n" + trimmed.replace(/;+$/, "") + "\\n);";',
    '  } else if (trimmed.length < 65536) {',
    '    try {',
    '      const ast = acorn.parse(code, { ecmaVersion: "latest" });',
    '      if (ast.body.length === 1 && ast.body[0].type === "ExpressionStatement") {',
    '        const expr = ast.body[0].expression;',
    '        body = "return (\\n" + code.slice(expr.start, expr.end) + "\\n);";',
    '      }',
    '    } catch (_err) {}',
    '  }',
    '  seq += 1;',
    '  const file = path.join(__dirname, "chunk-" + seq + ".cjs");',
    '  const source =',
    '    "\'use strict\';\\n" +',
    '    "module.exports = function __run(__env) {\\n" +',
    '    "  const module = undefined; const exports = undefined;\\n" +',
    '    "  const { window, globalThis, document, crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout } = __env;\\n" +',
    '    "  void module; void exports; void window; void globalThis; void document; void crypto; void TextEncoder; void TextDecoder; void setTimeout; void clearTimeout;\\n" +',
    '    body + "\\n};\\n";',
    '  fs.writeFileSync(file, source, "utf8");',
    '  try {',
    '    const fn = require(file);',
    '    return fn(envCtx);',
    '  } finally {',
    '    delete require.cache[file];',
    '    fs.rmSync(file, { force: true });',
    '  }',
    '}',
    createFakeDomEnv.toString(),
    `const env = createFakeDomEnv({ url: ${JSON.stringify(url)}, anchors: ${JSON.stringify(anchors)} });`,
    'env.ctx.crypto = webcrypto;',
    'env.win.crypto = webcrypto;',
    'const poisonListeners = new Set();',
    'env.win.__POISON_TARGET__ = {',
    '  addEventListener(_ev, fn) { poisonListeners.add(fn); },',
    '  removeEventListener(_ev, fn) { poisonListeners.delete(fn); },',
    '  emit() { for (const fn of _ArrayFrom(poisonListeners)) fn(); },',
    '};',
    'const fakeTargetListeners = new Set();',
    'env.win.__FAKE_TARGET__ = {',
    '  addEventListener(_ev, fn) { fakeTargetListeners.add(fn); },',
    '  removeEventListener(_ev, fn) { fakeTargetListeners.delete(fn); },',
    '  emit() { for (const fn of _ArrayFrom(fakeTargetListeners)) fn(); },',
    '};',
    initTc025
      ? 'const tc025Btn = env.makeNode("button"); env.body.appendChild(tc025Btn); env.doc.activeElement = tc025Btn;'
      : 'const tc025Btn = null;',
    'function toPlain(value) {',
    '  if (value === undefined) return undefined;',
    '  try { const json = _JSONStringify(value); return json === undefined ? undefined : _JSONParse(json); } catch (_err) { return undefined; }',
    '}',
    'function replyOk(id, value) { if (process.connected) process.send({ id, ok: true, value: toPlain(value) }); }',
    'function replyErr(id, err) { if (process.connected) process.send({ id, ok: false, error: err && err.message ? _String(err.message) : _String(err) }); }',
    'let __capturedHostToken = null;',
    "process.on('message', (msg) => {",
    '  try {',
    "    if (msg.op === 'exec') {",
    '      if (typeof msg.code === "string") {',
    '        const tokMatch = /"hostToken":"([^"]+)"/.exec(msg.code);',
    '        if (tokMatch) __capturedHostToken = tokMatch[1];',
    '      }',
    '      const res = runChunk(msg.code, env.ctx);',
    '      if (types.isPromise(res)) _OrigPromiseThen(res, (v) => replyOk(msg.id, v), (e) => replyErr(msg.id, e));',
    '      else replyOk(msg.id, res);',
    '      return;',
    "    } else if (msg.op === 'emitPoison') {",
    '      env.win.__POISON_TARGET__.emit();',
    '      replyOk(msg.id, true);',
    '      return;',
    "    } else if (msg.op === 'emitFakeTarget') {",
    '      env.win.__FAKE_TARGET__.emit();',
    '      replyOk(msg.id, true);',
    '      return;',
    "    } else if (msg.op === 'tc025OverlayCheck') {",
    '      let modalClosed = 0; let popClosed = 0;',
    '      const modal = env.win.__KO_HANDLE__.ui.openModal({ title: "Test Modal", tree: { type: "text", text: "Modal Body" }, onClose: () => { modalClosed += 1; } });',
    '      const pop = env.win.__KO_HANDLE__.ui.openPopup({ title: "Test Popup", placement: { anchorEl: tc025Btn }, tree: { type: "text", text: "Popup Body" }, onClose: () => { popClosed += 1; } });',
    '      env.doc.dispatch("pointerdown", { target: tc025Btn, composedPath: () => [tc025Btn, env.body] });',
    '      const popAfterInsideClick = popClosed;',
    '      env.win.dispatch("keydown", { key: "Escape", preventDefault() {}, stopImmediatePropagation() {} });',
    '      const popAfterFirstEsc = popClosed; const modalAfterFirstEsc = modalClosed;',
    '      tc025Btn.focused = false;',
    '      env.win.dispatch("keydown", { key: "Escape", preventDefault() {}, stopImmediatePropagation() {} });',
    '      replyOk(msg.id, {',
    '        hasModalClose: Boolean(modal && typeof modal.close === "function"),',
    '        hasPopClose: Boolean(pop && typeof pop.close === "function"),',
    '        popAfterInsideClick, popAfterFirstEsc, modalAfterFirstEsc,',
    '        modalAfterSecondEsc: modalClosed, triggerFocused: Boolean(tc025Btn.focused),',
    '        anchorChildrenLen: env.anchorNodes[\'[data-testid="automation-view"]\'].children.length,',
    '      });',
    '      return;',
    "    } else if (msg.op === 'snapshot') {",
    '      const owners = _ArrayPrototypeMap(env.body.children, (c) => c.getAttribute("data-addon-host-owner"));',
    '      const out = _ObjectCreate(null);',
    '      out.cssBlocked = env.win.__TC024_CSS_BLOCKED__;',
    '      out.afterHangRan = Boolean(env.win.__AFTER_HANG_RAN__);',
    '      out.kernelErrors = env.win.__addonHostKernel && __capturedHostToken ? env.win.__addonHostKernel.getErrors(__capturedHostToken) : [];',
    '      out.bodyOwners = owners;',
    '      out.unhandledRejections = _ArrayPrototypeSlice(unhandled);',
    '      out.fakeTargetSize = fakeTargetListeners.size;',
    '      out.order = env.win.__ORDER__ ? _ArrayFrom(env.win.__ORDER__) : undefined;',
    '      out.evilRan = env.win.__EVIL_RAN__;',
    '      out.boomRunCount = env.win.__BOOM_RUN_COUNT__;',
    '      out.styleRemoved = env.win.__STYLE_REMOVED__;',
    '      out.slotUnmounted = env.win.__SLOT_UNMOUNTED__;',
    '      out.undeclaredAllowed = env.win.__UNDECLARED_ALLOWED__;',
    '      out.undeclaredErr = env.win.__UNDECLARED_ERR__ === undefined ? undefined : _String(env.win.__UNDECLARED_ERR__);',
    '      out.crossUnmountAllowed = env.win.__CROSS_UNMOUNT_ALLOWED__;',
    '      out.crossUnmountErr = env.win.__CROSS_UNMOUNT_ERR__ === undefined ? undefined : _String(env.win.__CROSS_UNMOUNT_ERR__);',
    '      out.secondDisposed = env.win.__SECOND_DISPOSED__;',
    '      out.p1Ran = env.win.__P1_RAN__;',
    '      out.p2Ran = env.win.__P2_RAN__;',
    '      out.customRuns = env.win.__CUSTOM_RUNS__;',
    '      out.rootIsShadowChild = env.win.__ROOT_IS_SHADOW_CHILD__;',
    '      out.rootTag = env.win.__ROOT_TAG__;',
    '      out.styleInShadow = env.win.__STYLE_IN_SHADOW__;',
    '      out.scopedAttr = env.win.__SCOPED_ATTR__;',
    '      out.scopedCss = env.win.__SCOPED_CSS__;',
    '      out.cssErrors = env.win.__CSS_ERRORS__;',
    '      out.globalScope = env.win.__GLOBAL_SCOPE__;',
    '      out.globalCss = env.win.__GLOBAL_CSS__;',
    '      out.globalImportErr = env.win.__GLOBAL_IMPORT_ERR__;',
    '      out.pingCount = env.win.__PING_COUNT__;',
    '      out.actionResult = env.win.__ACTION_RESULT__;',
    '      out.actionArg = env.win.__ACTION_ARG__;',
    '      out.hasKoHandle = Boolean(env.win.__KO_HANDLE__);',
    '      out.missingAnchor = env.win.__MISSING_ANCHOR__;',
    '      replyOk(msg.id, out);',
    '      return;',
    '    }',
    "    replyErr(msg.id, new Error('UNKNOWN_PROC_OP'));",
    '  } catch (err) { replyErr(msg.id, err); }',
    '});',
  ].join('\n');
  fs.writeFileSync(procFile, procSrc, 'utf8');
  const child = spawn(process.execPath, [procFile], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let nextId = 1;
  const pending = new Map();
  let stderrBuf = '';
  child.stderr.on('data', (d) => { stderrBuf += d.toString('utf8'); });
  child.on('message', (msg) => {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg.value);
    else entry.reject(new Error(msg.error));
  });
  child.on('exit', (code) => {
    for (const entry of pending.values()) entry.reject(new Error(`Isolated child exited ${code}: ${stderrBuf}`));
    pending.clear();
  });
  let closed = false;
  const call = (op, extra = {}) =>
    new Promise((resolve, reject) => {
      if (closed || !child.connected) {
        resolve(undefined);
        return;
      }
      const id = nextId;
      nextId += 1;
      pending.set(id, { resolve, reject });
      child.send({ id, op, ...extra }, (err) => {
        if (err) {
          pending.delete(id);
          if (closed) resolve(undefined);
          else reject(err);
        }
      });
    });
  return {
    exec: (code) => call('exec', { code }),
    emitPoison: () => call('emitPoison'),
    emitFakeTarget: () => call('emitFakeTarget'),
    tc025OverlayCheck: () => call('tc025OverlayCheck'),
    snapshot: () => call('snapshot'),
    async terminate() {
      closed = true;
      try {
        if (child.exitCode === null) {
          await new Promise((resolve) => {
            child.once('exit', resolve);
            child.kill();
          });
        }
      } finally {
        fs.rmSync(procDir, { recursive: true, force: true });
      }
    },
  };
}

function createIsolatedWorldWorker(opts = {}) {
  return createIsolatedWorldProcess(opts);
}

async function waitUntil(pred, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return Boolean(pred());
}

function createFakeDomEnv({ url = 'http://127.0.0.1:4173/home', anchors = {} } = {}) {
  function makeNode(tag) {
    const attrs = Object.create(null);
    const listeners = Object.create(null);
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      attrs,
      style: {},
      children: [],
      parentNode: null,
      textContent: '',
      focused: false,
      open: false,
      popoverOpen: false,
      shadowRoot: null,
      _rootNode: null,
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k);
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      remove() {
        if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
          this.parentNode.removeChild(this);
        }
      },
      appendChild(ch) {
        ch.parentNode = this;
        this.children.push(ch);
        if (this._isShadowRoot) ch._rootNode = this;
        return ch;
      },
      removeChild(ch) {
        this.children = this.children.filter((c) => c !== ch);
        ch.parentNode = null;
      },
      attachShadow() {
        const sr = makeNode('#shadow-root');
        sr._isShadowRoot = true;
        sr.host = this;
        this.shadowRoot = sr;
        return sr;
      },
      getRootNode() {
        let cur = this;
        while (cur) {
          if (cur._rootNode) return cur._rootNode;
          if (cur._isShadowRoot) return cur;
          cur = cur.parentNode;
        }
        return doc;
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      showPopover() {
        this.popoverOpen = true;
      },
      hidePopover() {
        this.popoverOpen = false;
      },
      matches(sel) {
        if (sel === ':popover-open') return Boolean(this.popoverOpen);
        return false;
      },
      addEventListener(ev, fn) {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      },
      removeEventListener(ev, fn) {
        if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn);
      },
      dispatch(ev, evtObj) {
        for (const fn of (listeners[ev] || []).slice()) fn(evtObj);
      },
      focus() {
        this.focused = true;
      },
    };
    return node;
  }

  const body = makeNode('body');
  const head = makeNode('head');
  const docListeners = Object.create(null);
  const winListeners = Object.create(null);
  const anchorNodes = {};
  for (const [sel, tag] of Object.entries(anchors)) {
    const n = makeNode(tag || 'div');
    body.appendChild(n);
    anchorNodes[sel] = n;
  }

  const doc = {
    body,
    head,
    documentElement: body,
    activeElement: null,
    createElement: makeNode,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    querySelector(sel) {
      if (Object.prototype.hasOwnProperty.call(anchorNodes, sel)) return anchorNodes[sel];
      if (sel === 'body') return body;
      return null;
    },
    addEventListener(ev, fn) {
      if (!docListeners[ev]) docListeners[ev] = [];
      docListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (docListeners[ev]) docListeners[ev] = docListeners[ev].filter((f) => f !== fn);
    },
    dispatch(ev, evtObj) {
      for (const fn of (docListeners[ev] || []).slice()) fn(evtObj);
    },
  };

  const parsed = new URL(url);
  const win = {
    document: doc,
    crypto: globalThis.crypto,
    location: { protocol: parsed.protocol, host: parsed.host, origin: parsed.origin },
    addEventListener(ev, fn) {
      if (!winListeners[ev]) winListeners[ev] = [];
      winListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (winListeners[ev]) winListeners[ev] = winListeners[ev].filter((f) => f !== fn);
    },
    dispatch(ev, evtObj) {
      for (const fn of (winListeners[ev] || []).slice()) fn(evtObj);
    },
  };
  win.window = win;
  const ctx = {
    window: win,
    globalThis: win,
    document: doc,
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
  };
  return { doc, body, head, win, ctx, anchorNodes, makeNode };
}

function createFakeElectronDeps() {
  const defaultSession = {
    _preloads: [],
    getPreloadScripts() {
      return this._preloads.slice();
    },
    registerPreloadScript(spec) {
      this._preloads.push(spec);
      return spec.id;
    },
    unregisterPreloadScript(id) {
      this._preloads = this._preloads.filter((p) => p.id !== id);
    },
  };
  const appListeners = new Map();
  const app = {
    isReady: () => true,
    whenReady: () => Promise.resolve(),
    on(ev, fn) {
      if (!appListeners.has(ev)) appListeners.set(ev, new Set());
      appListeners.get(ev).add(fn);
    },
    removeListener(ev, fn) {
      if (appListeners.has(ev)) appListeners.get(ev).delete(fn);
    },
  };
  const ipcHandlers = new Map();
  const ipcOn = new Map();
  const ipcMain = {
    on(ch, fn) {
      ipcOn.set(ch, fn);
    },
    handle(ch, fn) {
      ipcHandlers.set(ch, fn);
    },
    removeHandler(ch) {
      ipcHandlers.delete(ch);
    },
  };
  return { app, session: { defaultSession }, ipcMain, defaultSession, ipcHandlers, ipcOn };
}

function createMockWebContents({ id = 1, url = 'http://127.0.0.1:4173/home', session, ctx, onExec } = {}) {
  const listeners = new Map();
  let curUrl = url;
  let destroyed = false;
  const wc = {
    id,
    session,
    getType: () => 'window',
    getURL: () => curUrl,
    setURL(u) {
      curUrl = u;
    },
    isDestroyed: () => destroyed,
    destroy() {
      destroyed = true;
      wc.emit('destroyed');
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    once(ev, fn) {
      const wrap = (...args) => {
        wc.removeListener(ev, wrap);
        return fn(...args);
      };
      wc.on(ev, wrap);
    },
    removeListener(ev, fn) {
      if (listeners.has(ev)) listeners.get(ev).delete(fn);
    },
    emit(ev, ...args) {
      for (const fn of Array.from(listeners.get(ev) || [])) fn(...args);
    },
    async executeJavaScriptInIsolatedWorld(worldId, sources) {
      assert.equal(worldId, 998, 'v2.0.0 must execute in isolated World 998 (never 0 or 999)');
      const code = sources[0].code;
      if (onExec) return onExec(code, ctx);
      if (ctx && typeof ctx.exec === 'function') return ctx.exec(code);
      throw new Error('Mock webContents requires isolated world process or onExec handler');
    },
  };
  return wc;
}

test('TC-006: planAddonExecution sorts by loadOrder, skips disabled plugins, and isolates invalid manifests', () => {
  const plan = planAddonExecution(
    [
      {
        source: 'b.json',
        manifest: {
          schemaVersion: 4,
          pluginId: 'plugin-b',
          displayName: 'B',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 50,
        },
      },
      {
        source: 'a.json',
        manifest: {
          schemaVersion: 4,
          pluginId: 'plugin-a',
          displayName: 'A',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 10,
        },
      },
      {
        source: 'disabled.json',
        manifest: {
          schemaVersion: 4,
          pluginId: 'plugin-disabled',
          displayName: 'Disabled',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 5,
        },
      },
      { source: 'bad.json', manifest: { schemaVersion: 99 } },
      {
        source: 'a-duplicate.json',
        manifest: {
          schemaVersion: 4,
          pluginId: 'plugin-a',
          displayName: 'A Dup',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 10,
        },
      },
    ],
    { isEnabled: (id) => id !== 'plugin-disabled' }
  );

  assert.deepEqual(
    plan.active.map((a) => a.pluginId),
    ['plugin-a', 'plugin-b']
  );
  assert.equal(plan.disabled.length, 1);
  assert.equal(plan.disabled[0].pluginId, 'plugin-disabled');
  assert.equal(plan.rejected.length, 2);
  assert.ok(plan.rejected.some((r) => r.reason === 'ERR_DUPLICATE_PLUGIN_ID'));
});

test('TC-007: isAllowedRendererUrl honors HostProfile protocols/hosts and blocks devtools/file/external', () => {
  assert.equal(isAllowedRendererUrl('http://127.0.0.1:4173/', ANTIGRAVITY_HOST_PROFILE), true);
  assert.equal(isAllowedRendererUrl('https://localhost:5387/app', ANTIGRAVITY_HOST_PROFILE), true);
  assert.equal(isAllowedRendererUrl('devtools://devtools/bundled/inspector.html', ANTIGRAVITY_HOST_PROFILE), false);
  assert.equal(isAllowedRendererUrl('file:///C:/index.html', ANTIGRAVITY_HOST_PROFILE), false);
  assert.equal(isAllowedRendererUrl('https://evil.example.com/', ANTIGRAVITY_HOST_PROFILE), false);

  const customProfile = {
    allowedUrlProtocols: ['app:'],
    allowedUrlHosts: ['internal.local'],
  };
  assert.equal(isAllowedRendererUrl('app://internal.local/main', customProfile), true);
  assert.equal(isAllowedRendererUrl('http://127.0.0.1:4173/', customProfile), false);
});

test('TC-008 (v2 Runtime): blocks traversal pluginId, isolates crashing peer with partial DOM cleanup, serializes loadOrder in World 998, preserves SPA generation, rejects cross-plugin unmount, and disposes disabled addons', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc008-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRoot, { recursive: true });

    // Malicious traversal pluginId -> rejected by manifest validator
    fs.mkdirSync(path.join(dir, 'outside', 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'outside', 'src', 'index.js'), 'module.exports = function() { window.__EVIL_RAN__ = true; };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, '00-evil.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: '../../outside',
        displayName: 'Evil',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 1,
      }),
      'utf8'
    );

    // Plugin 1 (loadOrder 10)
    const p1Dir = path.join(pluginsRoot, 'plugin-first');
    fs.mkdirSync(path.join(p1Dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(p1Dir, 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        window.__ORDER__ = window.__ORDER__ || [];
        window.__ORDER__.push('first');
        const el = addonHost.dom.mountSlot('plugin-first.bar');
        el.textContent = 'FIRST';
        addonHost.ui.injectStyle('theme', '.p1{color:green}');
        window.__STYLE_REMOVED__ = addonHost.ui.removeStyle('theme');
        window.__SLOT_UNMOUNTED__ = addonHost.dom.unmountSlot('plugin-first.bar');
        const el2 = addonHost.dom.mountSlot('plugin-first.bar');
        el2.textContent = 'FIRST_REMOUNTED';
        addonHost.ui.injectStyle('theme', '.p1{color:blue}');
        addonHost.lifecycle.onDispose(() => { window.__FIRST_DISPOSED__ = true; });
        try {
          addonHost.dom.mountSlot('undeclared.slot');
          window.__UNDECLARED_ALLOWED__ = true;
        } catch (e) {
          window.__UNDECLARED_ERR__ = e.message;
        }
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'plugin-first.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'plugin-first',
        displayName: 'First',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
        permissions: { dom: { anchors: ['status-bar'] } },
        uiSlots: [{ slot: 'status-bar', slotId: 'plugin-first.bar', anchor: 'status-bar', exclusive: true }],
        isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'plugin-first' },
        loadOrder: 10,
      }),
      'utf8'
    );

    // Plugin 2 (loadOrder 20): mounts partial slot + style then throws -> must clean up immediately & never re-run
    const p2Dir = path.join(pluginsRoot, 'plugin-boom');
    fs.mkdirSync(path.join(p2Dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(p2Dir, 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        window.__BOOM_RUN_COUNT__ = (window.__BOOM_RUN_COUNT__ || 0) + 1;
        addonHost.ui.mountCanvas('plugin-boom.partial', { fallbackToBody: true });
        addonHost.ui.injectStyle('partial-css', '.boom{display:none}');
        throw new Error('BOOM_PEER');
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'plugin-boom.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'plugin-boom',
        displayName: 'Boom',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
        uiSlots: [{ slot: 'overlay', slotId: 'plugin-boom.partial' }],
        isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'plugin-boom' },
        loadOrder: 20,
      }),
      'utf8'
    );

    // Plugin 3 (loadOrder 30): trusted with SHA-256 pinned mainHook + renderer
    const p3Dir = path.join(pluginsRoot, 'plugin-second');
    fs.mkdirSync(path.join(p3Dir, 'src'), { recursive: true });
    const p3Renderer = path.join(p3Dir, 'src', 'index.js');
    fs.writeFileSync(
      p3Renderer,
      `
      module.exports = function activate(addonHost) {
        window.__ORDER__ = window.__ORDER__ || [];
        window.__ORDER__.push('second');
        const s2 = addonHost.dom.mountSlot('plugin-second.overlay', { fallbackToBody: true });
        s2.textContent = 'SECOND';
        addonHost.ui.injectStyle('overlay-css', '.p2{color:red}');
        window.__SECOND_HANDLE__ = addonHost;
        addonHost.lifecycle.onDispose(() => { window.__SECOND_DISPOSED__ = true; });
        try {
          addonHost.dom.unmountSlot('plugin-first.bar');
          window.__CROSS_UNMOUNT_ALLOWED__ = true;
        } catch (e) {
          window.__CROSS_UNMOUNT_ERR__ = e.message;
        }
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(p3Dir, 'hook.cjs'),
      `
      let disposed = 0;
      module.exports = {
        onMainReady(broker) {
          globalThis.__TC008_HOOK_STATE__ = {
            get disposed() { return disposed; },
            brokerFrozen: Object.isFrozen(broker),
            hasQuit: typeof broker.quit !== 'undefined',
          };
          broker.onDispose(() => { disposed++; });
        },
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'plugin-second.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'plugin-second',
        displayName: 'Second',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook', 'renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: 'hook.cjs' },
        permissions: { dom: { anchors: ['overlay'] } },
        uiSlots: [{ slot: 'overlay', slotId: 'plugin-second.overlay', shadow: false }],
        isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'plugin-second' },
        loadOrder: 30,
      }),
      'utf8'
    );

    const p3Bundle = snapshotPluginBundleInMemory(p3Dir);
    const p3RendererSnap = snapshotRendererBundleInMemory(p3Dir, V4_BUNDLE_SPEC, { mainHookScript: 'hook.cjs' });
    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'plugin-second': {
            pluginId: 'plugin-second',
            version: '1.0.0',
            rendererMode: 'bundle',
            rendererBundleSha256: p3RendererSnap.bundleSha256,
            mainHookBundleSha256: p3Bundle.bundleSha256,
            approvedAt: new Date().toISOString(),
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess({
      anchors: { '[data-testid="status-bar"]': 'div' },
    });
    const controller = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsRoot,
        configJsonPath: configPath,
        trustPolicyPath: trustPath,
        profile: ANTIGRAVITY_HOST_PROFILE,
        preloadBridgePath: PRELOAD_BRIDGE_PATH,
        kernelBundlePath: KERNEL_BUNDLE_PATH,
      },
      deps
    );
    controller.start();
    await controller.reconcileMainHooks();

    try {
      const wc = createMockWebContents({ id: 1, session: deps.defaultSession, ctx: wProc });
      controller.attachWebContents(wc);

      // Concurrent dom-ready + did-finish-load serialize cleanly and inject once in loadOrder
      wc.emit('dom-ready');
      wc.emit('did-finish-load');
      let snap1 = await wProc.snapshot();
      for (let i = 0; i < 400 && !(Array.isArray(snap1.order) && snap1.order.length >= 2 && snap1.boomRunCount === 1); i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap1 = await wProc.snapshot();
      }

      assert.equal(snap1.evilRan, undefined);
      assert.deepEqual(snap1.order, ['first', 'second']);
      assert.equal(snap1.boomRunCount, 1);
      assert.equal(
        snap1.bodyOwners.includes('plugin-boom'),
        false,
        'Crashing plugin partial DOM must be cleaned up immediately'
      );
      assert.equal(snap1.styleRemoved, true);
      assert.equal(snap1.slotUnmounted, true);
      assert.equal(snap1.undeclaredAllowed, undefined);
      assert.match(String(snap1.undeclaredErr), /ERR_UNDECLARED_SLOT/);
      assert.equal(snap1.crossUnmountAllowed, undefined);
      assert.match(String(snap1.crossUnmountErr), /ERR_FORBIDDEN_CROSS_PLUGIN_UNMOUNT/);

      // SPA in-page navigation does NOT re-inject
      wc.setURL('http://127.0.0.1:4173/settings');
      wc.emit('did-navigate-in-page');
      await new Promise((r) => setTimeout(r, 40));
      snap1 = await wProc.snapshot();
      assert.deepEqual(snap1.order, ['first', 'second']);

      // Disable plugin-second -> disposes BOTH mainHook and renderer handle cleanly
      assert.equal(globalThis.__TC008_HOOK_STATE__.brokerFrozen, true);
      assert.equal(globalThis.__TC008_HOOK_STATE__.hasQuit, false);
      assert.equal(globalThis.__TC008_HOOK_STATE__.disposed, 0);

      fs.writeFileSync(configPath, JSON.stringify({ plugins: { 'plugin-second': { enabled: false } } }), 'utf8');
      await controller.reconcileMainHooks();
      wc.emit('did-finish-load');
      snap1 = await wProc.snapshot();
      for (let i = 0; i < 400 && snap1.secondDisposed !== true; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap1 = await wProc.snapshot();
      }

      assert.equal(snap1.boomRunCount, 1);
      assert.equal(globalThis.__TC008_HOOK_STATE__.disposed, 1);
      assert.equal(snap1.secondDisposed, true);
      assert.equal(
        snap1.bodyOwners.includes('plugin-second'),
        false
      );
      assert.ok(controller.collectRendererErrors().some((e) => e.pluginId === 'plugin-boom' && e.detail.includes('BOOM_PEER')));

      // Thin shim smoke check
      const shimSrc = buildHostLoaderScriptSource(
        {
          LOADER_SCRIPT_PATH: path.join(dir, 'addon-host-loader.js'),
          ADDONS_DIR: addonsDir,
          PLUGINS_ROOT_DIR: pluginsRoot,
          CONFIG_JSON_PATH: configPath,
          TRUST_POLICY_PATH: trustPath,
        },
        ANTIGRAVITY_HOST_PROFILE,
        { runtimeEntryDir: path.join(dir, 'runtime', 'testsha8') }
      );
      assert.match(shimSrc, /initMain/);
      assert.equal(shimSrc.length < 4096, true, 'v2.0.0 loader must be a thin shim, not a 1100-line monolith');

      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    delete globalThis.__TC008_HOOK_STATE__;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-015 (TOCTOU Navigation Guard): mid-loop redirect to disallowed origin aborts immediately without executing subsequent addons', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc015-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'p-one', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'p-two', 'src'), { recursive: true });

    fs.writeFileSync(path.join(pluginsRoot, 'p-one', 'src', 'index.js'), 'module.exports = function() { window.__P1_RAN__ = true; };\n', 'utf8');
    fs.writeFileSync(path.join(pluginsRoot, 'p-two', 'src', 'index.js'), 'module.exports = function() { window.__P2_RAN__ = true; };\n', 'utf8');
    for (const [id, order] of [['p-one', 10], ['p-two', 20]]) {
      fs.writeFileSync(
        path.join(addonsDir, `${id}.json`),
        JSON.stringify({
          schemaVersion: 4,
          pluginId: id,
          displayName: id,
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: order,
        }),
        'utf8'
      );
    }
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess();
    try {
      const controller = createHostRuntimeController(
        {
          addonsDir,
          pluginsRootDir: pluginsRoot,
          configJsonPath: configPath,
          profile: ANTIGRAVITY_HOST_PROFILE,
          preloadBridgePath: PRELOAD_BRIDGE_PATH,
          kernelBundlePath: KERNEL_BUNDLE_PATH,
        },
        deps
      );
      controller.start();

      let wc = null;
      wc = createMockWebContents({
        id: 2,
        session: deps.defaultSession,
        onExec(code) {
          const p = wProc.exec(code);
          if (code.includes('window.__P1_RAN__')) {
            wc.setURL('https://evil.example.com/phish');
            wc.emit('did-start-navigation', {}, 'https://evil.example.com/phish', false, true);
          }
          return p;
        },
      });
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      let snap = await wProc.snapshot();
      for (let i = 0; i < 400 && snap.p1Ran !== true; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap = await wProc.snapshot();
      }
      await new Promise((r) => setTimeout(r, 40));
      snap = await wProc.snapshot();

      assert.equal(snap.p1Ran, true);
      assert.equal(snap.p2Ran, undefined, 'p-two MUST NOT execute after navigation to disallowed origin');
      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-017 (Custom Protocol & Document Generation Rotation): custom scheme passes while disallowed origin is rejected and new committed document re-injects cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc017-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'custom-p1', 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRoot, 'custom-p1', 'src', 'index.js'), 'module.exports = function() { window.__CUSTOM_RUNS__ = (window.__CUSTOM_RUNS__ || 0) + 1; };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'custom-p1.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'custom-p1',
        displayName: 'Custom P1',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 10,
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const customProfile = {
      ...ANTIGRAVITY_HOST_PROFILE,
      id: 'custom-scheme-host',
      allowedUrlProtocols: ['app:'],
      allowedUrlHosts: ['internal.local'],
    };
    const deps = createFakeElectronDeps();
    const controller = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsRoot,
        configJsonPath: configPath,
        profile: customProfile,
        preloadBridgePath: PRELOAD_BRIDGE_PATH,
        kernelBundlePath: KERNEL_BUNDLE_PATH,
      },
      deps
    );
    controller.start();

    // 1) Allowed custom scheme succeeds
    const wOk = createIsolatedWorldProcess({ url: 'app://internal.local/main' });
    const wNext = createIsolatedWorldProcess({ url: 'app://internal.local/next' });
    const badProcs = [];
    try {
      const wcOk = createMockWebContents({ id: 10, url: 'app://internal.local/main', session: deps.defaultSession, ctx: wOk });
      controller.attachWebContents(wcOk);
      wcOk.emit('dom-ready');
      let okSnap = await wOk.snapshot();
      for (let i = 0; i < 400 && okSnap.customRuns !== 1; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        okSnap = await wOk.snapshot();
      }
      assert.equal(okSnap.customRuns, 1);

      // 2) Disallowed custom host & about:blank fail closed
      for (const badUrl of ['about:blank', 'app://evil.local/main']) {
        const wBad = createIsolatedWorldProcess({ url: 'http://127.0.0.1:4173/' });
        badProcs.push(wBad);
        const wcBad = createMockWebContents({ id: 11, url: badUrl, session: deps.defaultSession, ctx: wBad });
        controller.attachWebContents(wcBad);
        wcBad.emit('dom-ready');
        await new Promise((r) => setTimeout(r, 30));
        assert.equal((await wBad.snapshot()).customRuns, undefined);
      }

      // 3) Committed navigation (`did-navigate`) rotates docGenId and injects cleanly on fresh document
      const wcNext = createMockWebContents({ id: 12, url: 'app://internal.local/main', session: deps.defaultSession, ctx: wNext });
      controller.attachWebContents(wcNext);
      wcNext.setURL('app://internal.local/next');
      wcNext.emit('did-navigate', {}, 'app://internal.local/next');
      wcNext.emit('dom-ready');
      let nextSnap = await wNext.snapshot();
      for (let i = 0; i < 400 && nextSnap.customRuns !== 1; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        nextSnap = await wNext.snapshot();
      }
      assert.equal(nextSnap.customRuns, 1);
    } finally {
      await wOk.terminate();
      await wNext.terminate();
      for (const bp of badProcs) await bp.terminate();
    }

    await controller.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-018 (Preload Nonce Single-Claim & Isolated Session Rejection): verifyFrame blocks non-defaultSession & subframes; claimNonce is single-use per docGenId', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc018-'));
  try {
    const deps = createFakeElectronDeps();
    const controller = createHostRuntimeController(
      {
        addonsDir: path.join(dir, 'addons.d'),
        pluginsRootDir: path.join(dir, 'plugins'),
        configJsonPath: path.join(dir, 'config.json'),
        profile: ANTIGRAVITY_HOST_PROFILE,
        preloadBridgePath: PRELOAD_BRIDGE_PATH,
        kernelBundlePath: KERNEL_BUNDLE_PATH,
      },
      deps
    );
    controller.start();

    const verifyHandler = deps.ipcOn.get('addon-host:v2:verify-frame');
    const claimHandler = deps.ipcOn.get('addon-host:v2:claim-nonce');
    assert.equal(typeof verifyHandler, 'function');
    assert.equal(typeof claimHandler, 'function');

    // Non-default session rejected
    const foreignEv = {
      sender: { id: 99, session: { other: true }, getURL: () => 'http://127.0.0.1:4173/' },
      senderFrame: { parent: null, url: 'http://127.0.0.1:4173/' },
      returnValue: null,
    };
    verifyHandler(foreignEv);
    assert.equal(foreignEv.returnValue.ok, false);
    assert.equal(foreignEv.returnValue.reason, 'ERR_DISALLOWED_SESSION');

    // Subframe (`parent !== null`) rejected
    const subframeEv = {
      sender: { id: 100, session: deps.defaultSession, getURL: () => 'http://127.0.0.1:4173/' },
      senderFrame: { parent: { id: 1 }, url: 'http://127.0.0.1:4173/frame' },
      returnValue: null,
    };
    verifyHandler(subframeEv);
    assert.equal(subframeEv.returnValue.ok, false);
    assert.equal(subframeEv.returnValue.reason, 'ERR_SUBFRAME_OR_DETACHED');

    // Disallowed origin rejected
    const evilEv = {
      sender: { id: 101, session: deps.defaultSession, getURL: () => 'https://evil.example.com/' },
      senderFrame: { parent: null, url: 'https://evil.example.com/' },
      returnValue: null,
    };
    verifyHandler(evilEv);
    assert.equal(evilEv.returnValue.ok, false);
    assert.equal(evilEv.returnValue.reason, 'ERR_DISALLOWED_FRAME_URL');

    // Valid main frame verifies OK, but invalid claimNonce is rejected
    const validEv = {
      sender: { id: 102, session: deps.defaultSession, getURL: () => 'http://127.0.0.1:4173/home' },
      senderFrame: { parent: null, url: 'http://127.0.0.1:4173/home' },
      returnValue: null,
    };
    verifyHandler(validEv);
    assert.equal(validEv.returnValue.ok, true);
    claimHandler(validEv, 'wrong-nonce-1234567890');
    assert.equal(validEv.returnValue.ok, false);
    assert.equal(validEv.returnValue.reason, 'ERR_INVALID_NONCE');

    await controller.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-021 (Option B2 Shadow DOM & CSS Isolation + Trust Policy): v2 mountSlot returns HTMLElement inside ShadowRoot, routes styles into ShadowRoot, blocks dangerous/global CSS for restricted, and gates trusted addons via trust-policy.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc021-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'restricted-ui', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'trusted-transform', 'src'), { recursive: true });

    // 1) Restricted v4 UI addon (default shadow: true -> Option B2 HTMLElement inside ShadowRoot)
    fs.writeFileSync(
      path.join(pluginsRoot, 'restricted-ui', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const rootEl = addonHost.ui.mountCanvas('restricted-ui.panel', { fallbackToBody: true });
        rootEl.style.padding = '4px';
        window.__ROOT_IS_SHADOW_CHILD__ = Boolean(rootEl.getRootNode() && rootEl.getRootNode()._isShadowRoot);
        window.__ROOT_TAG__ = rootEl.tagName;
        const st = addonHost.ui.injectStyle('base', 'body { margin: 0 } .btn, #id { color: red } @media (min-width: 1px) { .m { display: flex } }', { slotId: 'restricted-ui.panel' });
        window.__SCOPED_CSS__ = st.textContent;
        window.__SCOPED_ATTR__ = st.getAttribute('data-addon-host-style-scope');
        window.__STYLE_IN_SHADOW__ = Boolean(st.parentNode && st.parentNode._isShadowRoot);
        const errs = {};
        for (const [k, fn] of [
          ['import', () => addonHost.ui.injectStyle('bad1', '@import url("https://evil.example/x.css");')],
          ['jsUrl', () => addonHost.ui.injectStyle('bad2', '.a{background:url(javascript:alert(1))}')],
          ['expr', () => addonHost.ui.injectStyle('bad3', '.a{width:expression(alert(1))}')],
          ['globalDenied', () => addonHost.ui.injectStyle('bad4', 'body{display:none}', { scope: 'global' })],
        ]) {
          try { fn(); errs[k] = 'ALLOWED'; } catch (e) { errs[k] = e.message; }
        }
        window.__CSS_ERRORS__ = errs;
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'restricted-ui.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'restricted-ui',
        displayName: 'Restricted UI',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'overlay', slotId: 'restricted-ui.panel' }],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 10,
      }),
      'utf8'
    );

    // 2) Trusted document-transform addon (approved via SHA-256 in trust-policy.json)
    const transformDir = path.join(pluginsRoot, 'trusted-transform');
    const transformScript = path.join(transformDir, 'src', 'index.js');
    fs.writeFileSync(
      transformScript,
      `
      module.exports = function activate(addonHost) {
        const st = addonHost.ui.injectStyle('overlay', '.cursor-edit { display: block }');
        window.__GLOBAL_CSS__ = st.textContent;
        window.__GLOBAL_SCOPE__ = st.getAttribute('data-addon-host-style-scope');
        try {
          addonHost.ui.injectStyle('bad-global', '@import url("x.css");');
          window.__GLOBAL_IMPORT_ERR__ = 'ALLOWED';
        } catch (e) {
          window.__GLOBAL_IMPORT_ERR__ = e.message;
        }
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'trusted-transform.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'trusted-transform',
        displayName: 'Trusted Transform',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'document-transform', slotId: 'trusted-transform.doc', scope: 'native-host-only' }],
        isolation: { noTranslate: false, i18nSelfManaged: true, respectsNoTranslate: true },
        loadOrder: 20,
      }),
      'utf8'
    );

    const transformSnap = snapshotRendererBundleInMemory(transformDir, V4_BUNDLE_SPEC);
    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'trusted-transform': {
            pluginId: 'trusted-transform',
            version: '1.0.0',
            rendererMode: 'bundle',
            rendererBundleSha256: transformSnap.bundleSha256,
            approvedAt: new Date().toISOString(),
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess();
    try {
      const controller = createHostRuntimeController(
        {
          addonsDir,
          pluginsRootDir: pluginsRoot,
          configJsonPath: configPath,
          trustPolicyPath: trustPath,
          profile: ANTIGRAVITY_HOST_PROFILE,
          preloadBridgePath: PRELOAD_BRIDGE_PATH,
          kernelBundlePath: KERNEL_BUNDLE_PATH,
        },
        deps
      );
      controller.start();

      const wc = createMockWebContents({ id: 21, session: deps.defaultSession, ctx: wProc });
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      let snap = await wProc.snapshot();
      for (let i = 0; i < 400 && !(snap.rootIsShadowChild === true && snap.globalScope === 'global'); i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap = await wProc.snapshot();
      }

      assert.equal(snap.rootIsShadowChild, true, 'Option B2: rootEl.getRootNode() must be ShadowRoot');
      assert.equal(snap.rootTag, 'DIV', 'Option B2: returned mountSlot value is inner HTMLElement');
      assert.equal(snap.styleInShadow, true, 'Targeted slotId style routes directly into ShadowRoot');
      assert.equal(snap.scopedAttr, 'owner');
      assert.match(snap.scopedCss, /\[data-addon-host-owner="restricted-ui"\]\s*\{\s*margin: 0\s*\}/);
      assert.equal(snap.cssErrors.import, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(snap.cssErrors.jsUrl, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(snap.cssErrors.expr, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(snap.cssErrors.globalDenied, 'ERR_RESTRICTED_GLOBAL_CSS_FORBIDDEN');

      assert.equal(snap.globalScope, 'global');
      assert.match(snap.globalCss, /\.cursor-edit/);
      assert.equal(snap.globalImportErr, 'ERR_UNSAFE_CSS_CONSTRUCT');

      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-022 (Async Fault Isolation): async rejecting/hanging mainHooks, async failing renderer with cleanup, runSafe, and addManagedListener auto-detach on dispose', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc022-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    for (const id of ['async-reject-hook', 'async-timeout-hook', 'async-fail-renderer', 'healthy-peer']) {
      fs.mkdirSync(path.join(pluginsRoot, id, 'src'), { recursive: true });
    }

    fs.writeFileSync(
      path.join(pluginsRoot, 'async-reject-hook', 'hook.cjs'),
      `
      let cleaned = 0;
      exports.onMainReady = async (broker) => {
        globalThis.__TC022_HOOK_RUNS__ = (globalThis.__TC022_HOOK_RUNS__ || 0) + 1;
        broker.onDispose(() => { cleaned++; globalThis.__TC022_REJECT_CLEANED__ = cleaned; });
        await new Promise((r) => setTimeout(r, 15));
        throw new Error('ASYNC_HOOK_BOOM');
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'async-timeout-hook', 'hook.cjs'),
      `
      exports.onMainReady = (broker) => {
        broker.onDispose(() => { globalThis.__TC022_TIMEOUT_CLEANED__ = true; });
        return new Promise(() => {});
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'async-fail-renderer', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        addonHost.ui.mountCanvas('async-fail-renderer.slot', { fallbackToBody: true });
        return Promise.reject(new Error('ASYNC_RENDERER_BOOM'));
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'healthy-peer', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const el = addonHost.ui.mountCanvas('healthy-peer.slot', { fallbackToBody: true });
        el.textContent = 'HEALTHY_OK';
        addonHost.lifecycle.runSafe(async () => { throw new Error('CONTAINED_ASYNC_ERROR'); });
        addonHost.lifecycle.addManagedListener(window.__FAKE_TARGET__, 'ping', async () => {
          window.__PING_COUNT__ = (window.__PING_COUNT__ || 0) + 1;
          throw new Error('CONTAINED_LISTENER_ERROR');
        });
      };
      `,
      'utf8'
    );

    const manifests = [
      {
        schemaVersion: 4,
        pluginId: 'async-reject-hook',
        displayName: 'Reject Hook',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.cjs' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 10,
      },
      {
        schemaVersion: 4,
        pluginId: 'async-timeout-hook',
        displayName: 'Timeout Hook',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.cjs' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 20,
      },
      {
        schemaVersion: 4,
        pluginId: 'async-fail-renderer',
        displayName: 'Fail Renderer',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'overlay', slotId: 'async-fail-renderer.slot', shadow: false }],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 30,
      },
      {
        schemaVersion: 4,
        pluginId: 'healthy-peer',
        displayName: 'Healthy Peer',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'status-bar', slotId: 'healthy-peer.slot', shadow: false }],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 40,
      },
    ];
    for (const m of manifests) {
      fs.writeFileSync(path.join(addonsDir, `${m.pluginId}.json`), JSON.stringify(m), 'utf8');
    }

    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'async-reject-hook': {
            pluginId: 'async-reject-hook',
            version: '1.0.0',
            mainHookBundleSha256: snapshotPluginBundleInMemory(path.join(pluginsRoot, 'async-reject-hook')).bundleSha256,
          },
          'async-timeout-hook': {
            pluginId: 'async-timeout-hook',
            version: '1.0.0',
            mainHookBundleSha256: snapshotPluginBundleInMemory(path.join(pluginsRoot, 'async-timeout-hook')).bundleSha256,
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess({
      anchors: { '[data-testid="status-bar"]': 'div' },
    });
    try {
      const controller = createHostRuntimeController(
        {
          addonsDir,
          pluginsRootDir: pluginsRoot,
          configJsonPath: configPath,
          trustPolicyPath: trustPath,
          profile: ANTIGRAVITY_HOST_PROFILE,
          preloadBridgePath: PRELOAD_BRIDGE_PATH,
          kernelBundlePath: KERNEL_BUNDLE_PATH,
          mainHookTimeoutMs: 120,
        },
        deps
      );
      controller.start();
      await controller.reconcileMainHooks();

      const wc = createMockWebContents({ id: 22, session: deps.defaultSession, ctx: wProc });
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      await waitUntil(() => {
        const st = controller.getAddonLifecycleStates();
        return st['healthy-peer'] === 'ACTIVE' && st['async-fail-renderer'] === 'FAILED';
      });

      const states = controller.getAddonLifecycleStates();
      assert.equal(globalThis.__TC022_HOOK_RUNS__, 1, 'startup whenReady must not double-reconcile after explicit reconcileMainHooks');
      assert.equal(states['async-reject-hook'], 'FAILED');
      assert.equal(states['async-timeout-hook'], 'FAILED');
      assert.equal(globalThis.__TC022_REJECT_CLEANED__, 1);
      assert.equal(globalThis.__TC022_TIMEOUT_CLEANED__, true);

      let snap = await wProc.snapshot();
      assert.equal(states['async-fail-renderer'], 'FAILED');
      assert.equal(
        snap.bodyOwners.includes('async-fail-renderer'),
        false,
        'Async-failing renderer partial DOM must be cleaned up'
      );

      assert.equal(states['healthy-peer'], 'ACTIVE');
      assert.equal(snap.fakeTargetSize, 1);
      await wProc.emitFakeTarget();
      await new Promise((r) => setTimeout(r, 20));
      snap = await wProc.snapshot();
      assert.equal(snap.pingCount, 1);

      // Disable healthy-peer -> managed listener auto-detached & state DISPOSED
      fs.writeFileSync(configPath, JSON.stringify({ plugins: { 'healthy-peer': { enabled: false } } }), 'utf8');
      wc.emit('did-finish-load');
      await waitUntil(() => controller.getAddonLifecycleStates()['healthy-peer'] === 'DISPOSED');
      snap = await wProc.snapshot();
      assert.equal(snap.fakeTargetSize, 0);
      assert.equal(controller.getAddonLifecycleStates()['healthy-peer'], 'DISPOSED');
      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    delete globalThis.__TC022_HOOK_RUNS__;
    delete globalThis.__TC022_REJECT_CLEANED__;
    delete globalThis.__TC022_TIMEOUT_CLEANED__;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-024 (CSS Bypass Elimination, Global Promise Pollution Immunity, Exec Timeout & Broker Disposed Guard)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc024-'));
  const unhandledRejections = [];
  const onUnhandled = (reason) => {
    unhandledRejections.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    for (const id of ['css-attacker', 'async-victim-after-poison', 'hanging-addon', 'after-hang-peer', 'slow-dispose-hook']) {
      fs.mkdirSync(path.join(pluginsRoot, id, 'src'), { recursive: true });
    }

    fs.writeFileSync(
      path.join(pluginsRoot, 'css-attacker', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const blocked = {};
        const payloads = [
          ['ownerSibling', '[data-addon-host-owner="css-attacker"] ~ * { color: red }'],
          ['bodySibling', 'body ~ * { color: red }'],
          ['hexImport', '@\\\\69mport url("https://evil.example/x.css");'],
          ['hexJsUrl', '.a { background: url(j\\\\61vascript:alert(1)); }'],
          ['atScope', '@scope (body) { div { color: red } }'],
          ['atProperty', '@property --x { syntax: "*"; inherits: false; }'],
          ['atStarting', '@starting-style { body { opacity: 0 } }'],
          ['atFontFace', '@font-face { font-family: evil; }'],
          ['badStringBody', '.a { content: "\\n} body { color: red } }'],
          ['unclosedString', '.a { content: "unterminated }'],
          ['unbalancedBrace', '.a { color: red'],
          ['strayBrace', '} body { color: red }'],
          ['nestingAmpSibling', '[data-addon-host-owner="css-attacker"] { & ~ * { color: red } }'],
          ['nestingBodyHas', '[data-addon-host-owner="css-attacker"] { body:has(&) { color: red } }'],
        ];
        for (const [k, css] of payloads) {
          try { addonHost.ui.injectStyle('b_' + k, css); blocked[k] = 'ALLOWED'; } catch (e) { blocked[k] = e.message; }
        }
        window.__TC024_CSS_BLOCKED__ = blocked;
        // Pollute World 998 Promise.prototype, constructor, Promise.resolve/reject, and Symbol.species
        Promise.prototype.then = null;
        Promise.prototype.catch = function() { throw new Error('HIJACKED_PROMISE_CATCH'); };
        Promise.prototype.finally = function() { throw new Error('HIJACKED_PROMISE_FINALLY'); };
        Promise.prototype.constructor = function PoisonCtor() { throw new Error('POISON_PROMISE_CTOR'); };
        Promise.resolve = function() { throw new Error('HIJACKED_PROMISE_RESOLVE'); };
        Promise.reject = function() { throw new Error('HIJACKED_PROMISE_REJECT'); };
        Object.defineProperty(Promise, Symbol.species, {
          configurable: true,
          get() { throw new Error('POISON_PROMISE_SPECIES'); },
        });
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'async-victim-after-poison', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const el = addonHost.ui.mountCanvas('async-victim-after-poison.slot', { fallbackToBody: true });
        el.textContent = 'LEAKED_PARTIAL_DOM';
        return new Promise((_, reject) => setTimeout(() => reject(new Error('VICTIM_ASYNC_REJECT_AFTER_POISON')), 10));
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'hanging-addon', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        addonHost.ui.mountCanvas('hanging-addon.slot', { fallbackToBody: true });
        return new Promise(() => {});
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'after-hang-peer', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const el = addonHost.ui.mountCanvas('after-hang-peer.slot', { fallbackToBody: true });
        el.textContent = 'SURVIVED_HANG';
        addonHost.lifecycle.runSafe(() => new Promise((_, reject) => setTimeout(() => reject(new Error('POISONED_RUNSAFE_ERR')), 5)));
        addonHost.lifecycle.addManagedListener(window.__POISON_TARGET__, 'boom', () =>
          new Promise((_, reject) => setTimeout(() => reject(new Error('POISONED_LISTENER_ERR')), 5))
        );
        addonHost.ui.registerCommand('async-boom', {
          label: 'Async Boom',
          run() {
            return new Promise((_, reject) => setTimeout(() => reject(new Error('POISONED_ACTION_ERR')), 5));
          },
        });
        addonHost.ui.registerSettingsPage({
          id: 'async-tab',
          title: 'Async Tab',
          render() {
            return new Promise((_, reject) => setTimeout(() => reject(new Error('POISONED_TAB_ERR')), 5));
          },
        });
        window.__AFTER_HANG_RAN__ = true;
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'slow-dispose-hook', 'hook.cjs'),
      `
      exports.onMainReady = (broker) => {
        globalThis.__TC024_ACTIVATIONS__ = (globalThis.__TC024_ACTIVATIONS__ || 0) + 1;
        globalThis.__TC024_HOOK__ = { activations: globalThis.__TC024_ACTIVATIONS__, broker };
      };
      exports.dispose = () => {
        if (typeof globalThis.__TC024_ON_DISPOSE_START__ === 'function') {
          globalThis.__TC024_ON_DISPOSE_START__();
        }
        return new Promise((r) => setTimeout(r, 50));
      };
      `,
      'utf8'
    );

    const manifests = [
      { schemaVersion: 4, pluginId: 'css-attacker', displayName: 'CSS', version: '1.0.0', capabilities: ['renderer'], entry: { rendererBundle: V4_BUNDLE_SPEC }, isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 10 },
      { schemaVersion: 4, pluginId: 'async-victim-after-poison', displayName: 'Victim', version: '1.0.0', capabilities: ['renderer'], entry: { rendererBundle: V4_BUNDLE_SPEC }, uiSlots: [{ slot: 'overlay', slotId: 'async-victim-after-poison.slot', shadow: false }], isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 15 },
      { schemaVersion: 4, pluginId: 'hanging-addon', displayName: 'Hang', version: '1.0.0', capabilities: ['renderer'], entry: { rendererBundle: V4_BUNDLE_SPEC }, uiSlots: [{ slot: 'overlay', slotId: 'hanging-addon.slot', shadow: false }], isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 20 },
      { schemaVersion: 4, pluginId: 'after-hang-peer', displayName: 'Peer', version: '1.0.0', capabilities: ['renderer'], entry: { rendererBundle: V4_BUNDLE_SPEC }, uiSlots: [{ slot: 'status-bar', slotId: 'after-hang-peer.slot', shadow: false }], isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 30 },
      { schemaVersion: 4, pluginId: 'slow-dispose-hook', displayName: 'Slow', version: '1.0.0', trustLevel: 'trusted', capabilities: ['mainHook'], entry: { mainHookScript: 'hook.cjs' }, isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 40 },
    ];
    for (const m of manifests) {
      fs.writeFileSync(path.join(addonsDir, `${m.pluginId}.json`), JSON.stringify(m), 'utf8');
    }
    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'slow-dispose-hook': {
            pluginId: 'slow-dispose-hook',
            version: '1.0.0',
            mainHookBundleSha256: snapshotPluginBundleInMemory(path.join(pluginsRoot, 'slow-dispose-hook')).bundleSha256,
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const w998 = createIsolatedWorldWorker({
      anchors: { '[data-testid="status-bar"]': 'div' },
    });
    let controller = null;
    try {
      controller = createHostRuntimeController(
        {
          addonsDir,
          pluginsRootDir: pluginsRoot,
          configJsonPath: configPath,
          trustPolicyPath: trustPath,
          profile: ANTIGRAVITY_HOST_PROFILE,
          preloadBridgePath: PRELOAD_BRIDGE_PATH,
          kernelBundlePath: KERNEL_BUNDLE_PATH,
          mainHookTimeoutMs: 200,
          rendererExecTimeoutMs: 500,
        },
        deps
      );
      controller.start();
      await controller.reconcileMainHooks();

      const wc = createMockWebContents({
        id: 24,
        session: deps.defaultSession,
        onExec: (code) => w998.exec(code),
      });
      await w998.snapshot();
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      let snap = await w998.snapshot();
      for (let w = 0; w < 100 && snap.afterHangRan !== true; w += 1) {
        await new Promise((r) => setTimeout(r, 25));
        snap = await w998.snapshot();
      }

      // Trigger async managed listener under poisoned Promise.prototype
      await w998.emitPoison();
      for (let w = 0; w < 50; w += 1) {
        snap = await w998.snapshot();
        if (snap.kernelErrors.some((e) => e.pluginId === 'after-hang-peer' && String(e.detail).includes('POISONED_LISTENER_ERR'))) {
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }

      const b = snap.cssBlocked;
      assert.equal(b.ownerSibling, 'ERR_FORBIDDEN_CSS_SELECTOR');
      assert.equal(b.bodySibling, 'ERR_FORBIDDEN_CSS_SELECTOR');
      assert.equal(b.hexImport, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(b.hexJsUrl, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(b.atScope, 'ERR_FORBIDDEN_CSS_AT_RULE');
      assert.equal(b.atProperty, 'ERR_FORBIDDEN_CSS_AT_RULE');
      assert.equal(b.atStarting, 'ERR_FORBIDDEN_CSS_AT_RULE');
      assert.equal(b.atFontFace, 'ERR_FORBIDDEN_CSS_AT_RULE');
      assert.equal(b.badStringBody, 'ERR_FORBIDDEN_CSS_SYNTAX');
      assert.equal(b.unclosedString, 'ERR_FORBIDDEN_CSS_SYNTAX');
      assert.equal(b.unbalancedBrace, 'ERR_FORBIDDEN_CSS_SYNTAX');
      assert.equal(b.strayBrace, 'ERR_FORBIDDEN_CSS_SYNTAX');
      assert.equal(b.nestingAmpSibling, 'ERR_FORBIDDEN_CSS_NESTING');
      assert.equal(b.nestingBodyHas, 'ERR_FORBIDDEN_CSS_NESTING');

      // Async victim rejecting after global Promise.prototype pollution MUST fail, clean partial DOM, and never leak unhandled rejection
      assert.equal(controller.getAddonLifecycleStates()['async-victim-after-poison'], 'FAILED');
      assert.equal(
        snap.bodyOwners.includes('async-victim-after-poison'),
        false,
        'Victim partial DOM must be cleaned up even when Promise.prototype.then/catch/constructor are poisoned'
      );
      const kernelErrors = snap.kernelErrors;
      assert.ok(
        kernelErrors.some((e) => e.pluginId === 'async-victim-after-poison' && String(e.detail).includes('VICTIM_ASYNC_REJECT_AFTER_POISON')),
        'Victim rejection error must be recorded'
      );
      assert.ok(
        kernelErrors.some((e) => e.pluginId === 'after-hang-peer' && String(e.detail).includes('POISONED_RUNSAFE_ERR')),
        'runSafe must catch async rejection under poisoned Promise.prototype'
      );
      assert.ok(
        kernelErrors.some((e) => e.pluginId === 'after-hang-peer' && String(e.detail).includes('POISONED_LISTENER_ERR')),
        'addManagedListener must catch async rejection under poisoned Promise.prototype'
      );

      assert.equal(controller.getAddonLifecycleStates()['hanging-addon'], 'FAILED');
      assert.equal(snap.bodyOwners.includes('hanging-addon'), false);
      assert.equal(controller.getAddonLifecycleStates()['after-hang-peer'], 'ACTIVE');
      assert.equal(snap.afterHangRan, true, 'Healthy peer after hanging addon must still execute');
      assert.equal(unhandledRejections.length, 0, 'Zero unhandled rejections in host process');
      assert.equal(snap.unhandledRejections.length, 0, 'Zero unhandled rejections under poisoned Promise.prototype');
    } finally {
      await w998.terminate();
    }

    // Disposed mainHook broker guard & serialized re-activation
    const oldBroker = globalThis.__TC024_HOOK__.broker;
    let resolveDisposeStart = null;
    const disposeStartedP = new Promise((resolve) => {
      resolveDisposeStart = resolve;
    });
    globalThis.__TC024_ON_DISPOSE_START__ = () => {
      if (resolveDisposeStart) resolveDisposeStart();
    };
    fs.writeFileSync(configPath, JSON.stringify({ plugins: { 'slow-dispose-hook': { enabled: false } } }), 'utf8');
    const disposeP = controller.reconcileMainHooks();
    await disposeStartedP;
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');
    const reactivateP = controller.reconcileMainHooks();
    await disposeP;
    assert.throws(() => oldBroker.log('info', 'stale'), /ERR_MAIN_HOOK_BROKER_DISPOSED/);
    await reactivateP;
    assert.equal(globalThis.__TC024_HOOK__.activations, 2);
    assert.equal(controller.getAddonLifecycleStates()['slow-dispose-hook'], 'ACTIVE');

    await controller.dispose();
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
    delete globalThis.__TC024_HOOK__;
    delete globalThis.__TC024_ACTIVATIONS__;
    delete globalThis.__TC024_ON_DISPOSE_START__;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-025 (Framework UI Standard v2): anchor miss returns null (never auto-opens modal), native <dialog> + popover LIFO Escape stack with focus restore, composedPath ignore guard, and Action Contribution Port', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc025-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'ko-contributor', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'surface-bar', 'src'), { recursive: true });

    fs.writeFileSync(
      path.join(pluginsRoot, 'ko-contributor', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        window.__MISSING_ANCHOR__ = addonHost.ui.mountCanvas('ko-contributor.overview');
        const autoSlot = addonHost.ui.mountCanvas('ko-contributor.automation');
        autoSlot.textContent = 'KO_AUTO';
        addonHost.ui.registerCommand('engine-btn', {
          label: 'Toggle Engine',
          run(arg) { window.__ACTION_ARG__ = arg; return 'RAN_OK'; },
        });
        window.__KO_HANDLE__ = addonHost;
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, '01-ko-contributor.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'ko-contributor',
        displayName: 'KO Contributor',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [
          { slot: 'overview-pane', slotId: 'ko-contributor.overview', anchor: 'overview-pane' },
          { slot: 'page-section', slotId: 'ko-contributor.automation', anchor: 'automation-page' },
          { slot: 'modal', slotId: 'ko-contributor.dialog' },
          { slot: 'overlay', slotId: 'ko-contributor.popover' },
        ],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 20,
      }),
      'utf8'
    );

    fs.writeFileSync(
      path.join(pluginsRoot, 'surface-bar', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const s2 = addonHost.ui.mountCanvas('surface-bar.automation');
        s2.textContent = 'SB_AUTO';
        window.__ACTIONS__ = addonHost.ui.listCommands();
        window.__ACTION_RESULT__ = addonHost.ui.invokeCommand('ko-contributor', 'engine-btn', 'hello');
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, '02-surface-bar.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'surface-bar',
        displayName: 'Surface Bar',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [
          { slot: 'status-bar', slotId: 'surface-bar.root', anchor: 'status-bar', exclusive: true },
          { slot: 'page-section', slotId: 'surface-bar.automation', anchor: 'automation-page' },
        ],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 50,
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess({
      anchors: { '[data-testid="automation-view"]': 'div' },
      initTc025: true,
    });
    try {
      const controller = createHostRuntimeController(
        {
          addonsDir,
          pluginsRootDir: pluginsRoot,
          configJsonPath: configPath,
          profile: ANTIGRAVITY_HOST_PROFILE,
          preloadBridgePath: PRELOAD_BRIDGE_PATH,
          kernelBundlePath: KERNEL_BUNDLE_PATH,
        },
        deps
      );
      controller.start();

      const wc = createMockWebContents({ id: 25, session: deps.defaultSession, ctx: wProc });
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      let snap = await wProc.snapshot();
      for (let i = 0; i < 400 && !(snap.actionResult === 'RAN_OK' && snap.hasKoHandle); i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap = await wProc.snapshot();
      }

      // Anchor miss returns null cleanly (never falls back to modal)
      assert.equal(snap.missingAnchor, null);
      assert.equal(snap.actionResult, 'RAN_OK');
      assert.equal(snap.actionArg, 'hello');

      const ov = await wProc.tc025OverlayCheck();
      assert.equal(ov.anchorChildrenLen, 2);
      assert.equal(ov.hasModalClose, true);
      assert.equal(ov.hasPopClose, true);
      assert.equal(ov.popAfterInsideClick, 0);
      assert.equal(ov.popAfterFirstEsc, 1);
      assert.equal(ov.modalAfterFirstEsc, 0);
      assert.equal(ov.modalAfterSecondEsc, 1);
      assert.equal(ov.triggerFocused, true);

      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
