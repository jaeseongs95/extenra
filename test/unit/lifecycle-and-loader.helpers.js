'use strict';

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
    '      env.doc.dispatch("pointerdown", { target: tc025Btn, isTrusted: true, composedPath: () => [tc025Btn, env.body] });',
    '      const popAfterInsideClick = popClosed;',
    '      env.win.dispatch("keydown", { key: "Escape", isTrusted: true, preventDefault() {}, stopImmediatePropagation() {} });',
    '      const popAfterFirstEsc = popClosed; const modalAfterFirstEsc = modalClosed;',
    '      tc025Btn.focused = false;',
    '      env.win.dispatch("keydown", { key: "Escape", isTrusted: true, preventDefault() {}, stopImmediatePropagation() {} });',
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

module.exports = {
  assert,
  fs,
  os,
  path,
  spawn,
  acorn,
  planAddonExecution,
  isAllowedRendererUrl,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
  createHostRuntimeController,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  KERNEL_BUNDLE_PATH,
  PRELOAD_BRIDGE_PATH,
  createIsolatedWorldProcess,
  createIsolatedWorldWorker,
  waitUntil,
  createFakeDomEnv,
  createFakeElectronDeps,
  createMockWebContents,
};
