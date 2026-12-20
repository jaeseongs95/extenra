'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { SHADOW_MODES } = require('../../src/core/domain-enums');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { startRemoteLanServer } = require('../../src/adapters/remote-web/remote-lan-server');
const { assertValidPolicyName } = require('../../src/adapters/remote-web/trusted-types-guard');
const {
  makeResolvedPromise,
  observeAsyncValue,
  safeResolveAndThen,
} = require('../../src/runtime/renderer/promise-safe');
const { createServiceBus } = require('../../src/runtime/renderer/service-bus');
const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

function loadFreshModule(relPath) {
  const full = require.resolve(relPath);
  const saved = require.cache[full];
  delete require.cache[full];
  try {
    return require(full);
  } finally {
    if (saved) require.cache[full] = saved;
    else delete require.cache[full];
  }
}

function loadFreshRemoteBootstrapIsolated() {
  const domGuardPath = require.resolve('../../src/adapters/remote-web/dom-guard');
  const bootPath = require.resolve('../../src/adapters/remote-web/remote-bootstrap');
  const savedDom = require.cache[domGuardPath];
  const savedBoot = require.cache[bootPath];
  delete require.cache[domGuardPath];
  delete require.cache[bootPath];
  try {
    return require(bootPath);
  } finally {
    if (savedDom) require.cache[domGuardPath] = savedDom;
    else delete require.cache[domGuardPath];
    if (savedBoot) require.cache[bootPath] = savedBoot;
    else delete require.cache[bootPath];
  }
}

function makeFakeDom({ allowShadow = true } = {}) {
  const byId = new Map();
  const winListeners = new Map();

  function makeEl(tagName) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: String(tagName || '').toUpperCase(),
      nodeType: tagName === '#shadow-root' ? 11 : 1,
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
        removeProperty(k) {
          delete this[k];
        },
      },
      className: '',
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      open: false,
      isConnected: true,
      parentNode: null,
      parentElement: null,
      children,
      childNodes: children,
      shadowRoot: null,
      _closedRoot: null,
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        if (key === 'id') {
          const prev = attrs.get('id');
          if (prev && byId.get(prev) === el) byId.delete(prev);
          attrs.set('id', val);
          byId.set(val, el);
          return;
        }
        if (key === 'class') el.className = val;
        if (key === 'hidden') el.hidden = true;
        if (key === 'disabled') el.disabled = true;
        if (key === 'open') el.open = true;
        attrs.set(key, val);
      },
      getAttribute(k) {
        const key = String(k);
        return attrs.has(key) ? attrs.get(key) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        const key = String(k);
        if (key === 'id') {
          const prev = attrs.get('id');
          if (prev && byId.get(prev) === el) byId.delete(prev);
        }
        if (key === 'hidden') el.hidden = false;
        if (key === 'disabled') el.disabled = false;
        if (key === 'open') el.open = false;
        attrs.delete(key);
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        child.parentElement = el.nodeType === 1 ? el : null;
        const ownerSr = el.nodeType === 11 ? el : el._ownerShadowRoot || null;
        child._ownerShadowRoot = ownerSr;
        const propagate = (n) => {
          if (!n || !n.children) return;
          for (const c of n.children) {
            c._ownerShadowRoot = ownerSr;
            propagate(c);
          }
        };
        propagate(child);
        children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        const idx = ref ? children.indexOf(ref) : -1;
        child.parentNode = el;
        child.parentElement = el.nodeType === 1 ? el : null;
        const ownerSr = el.nodeType === 11 ? el : el._ownerShadowRoot || null;
        child._ownerShadowRoot = ownerSr;
        const propagate = (n) => {
          if (!n || !n.children) return;
          for (const c of n.children) {
            c._ownerShadowRoot = ownerSr;
            propagate(c);
          }
        };
        propagate(child);
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
          child.parentElement = null;
        }
        return child;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const list = (listeners.get(ev.type) || []).slice();
        let stopped = false;
        if (typeof ev.stopImmediatePropagation !== 'function') {
          ev.stopImmediatePropagation = () => {
            stopped = true;
          };
        }
        for (const fn of list) {
          fn(ev);
          if (stopped) break;
        }
        return !ev.defaultPrevented;
      },
      focus() {
        doc.activeElement = el;
        if (el._ownerShadowRoot) {
          el._ownerShadowRoot.activeElement = el;
        }
      },
      get firstChild() {
        return children[0] || null;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const parts = String(sel)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const matches = [];
        const matchOne = (node, p) => {
          if (!node || node.nodeType !== 1) return false;
          if (p.startsWith('#')) return node.getAttribute('id') === p.slice(1);
          const notHidden = p.includes(':not([hidden])');
          const notDisabled = p.includes(':not([disabled])');
          const base = p.replace(/:not\(\[[^\]]+]\)/g, '');
          if (notHidden && (node.hidden || node.hasAttribute('hidden'))) return false;
          if (notDisabled && (node.disabled || node.hasAttribute('disabled'))) return false;
          const attrIdx = base.indexOf('[');
          const tagPart = (attrIdx >= 0 ? base.slice(0, attrIdx) : base).toUpperCase();
          if (tagPart && tagPart !== '*' && node.tagName !== tagPart) return false;
          if (attrIdx >= 0) {
            const endIdx = base.indexOf(']', attrIdx + 1);
            if (endIdx < 0) return false;
            const inner = base.slice(attrIdx + 1, endIdx);
            const eq = inner.indexOf('=');
            if (eq < 0) {
              if (!node.hasAttribute(inner)) return false;
            } else {
              const k = inner.slice(0, eq);
              const v = inner.slice(eq + 1).replace(/^"|"$/g, '');
              if (node.getAttribute(k) !== v) return false;
            }
          }
          return true;
        };
        const visited = new Set();
        const walk = (node) => {
          if (!node || visited.has(node)) return;
          visited.add(node);
          for (const ch of node.children || []) {
            if (parts.some((p) => matchOne(ch, p))) matches.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return matches;
      },
    };
    if (allowShadow) {
      el.attachShadow = (init) => {
        const sr = makeEl('#shadow-root');
        sr.mode = init && init.mode ? init.mode : SHADOW_MODES.OPEN;
        sr.host = el;
        sr.activeElement = null;
        if (sr.mode === SHADOW_MODES.OPEN) {
          el.shadowRoot = sr;
        } else {
          el._closedRoot = sr;
        }
        return sr;
      };
    }
    return el;
  }

  const documentElement = makeEl('html');
  const body = makeEl('body');
  documentElement.appendChild(body);
  const doc = {
    documentElement,
    body,
    activeElement: null,
    createElement: makeEl,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
  };
  const win = {
    location: {
      href: 'https://antigravity.static.usercontent.goog/web/test',
      origin: 'https://antigravity.static.usercontent.goog',
    },
    innerHeight: 800,
    innerWidth: 1280,
    crypto: globalThis.crypto,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const fn of (winListeners.get(ev.type) || []).slice()) fn(ev);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
  };
  win.window = win;
  return { doc, win, makeEl };
}

function makePackedAddon(pluginId, overrides = {}) {
  const { activate, ...metaOverrides } = overrides;
  return {
    pluginMeta: {
      schemaVersion: 4,
      pluginId,
      displayName: pluginId,
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      ...metaOverrides,
    },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => {
        module.exports = (host) => {
          if (typeof activate === 'function') activate(host);
        };
      });
    },
  };
}

function httpGet(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('remote-lan-server sends X-Frame-Options: DENY on all responses, frame-ancestors none on landing HTML, and Korean wrapping CSS', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v605-lan-'));
  let srv = null;
  try {
    fs.writeFileSync(path.join(tmpDir, 'test.user.js'), '// ==UserScript==\n// @name Test\n// ==/UserScript==\nconsole.log(1);\n', 'utf8');
    srv = await startRemoteLanServer({
      distDir: tmpDir,
      bindHost: '127.0.0.1',
      port: 0,
      once: true,
    });
    const base = `http://127.0.0.1:${srv.port}`;
    const landing = await httpGet(`${base}/${srv.token}/`);
    assert.equal(landing.statusCode, 200);
    assert.equal(landing.headers['x-frame-options'], 'DENY');
    assert.match(String(landing.headers['content-security-policy'] || ''), /frame-ancestors 'none'/);
    assert.match(landing.body, /word-break:keep-all/);
    assert.match(landing.body, /overflow-wrap:break-word/);

    const installAlias = await httpGet(`${base}/${srv.token}/install`);
    assert.equal(installAlias.statusCode, 200);
    assert.equal(installAlias.headers['x-frame-options'], 'DENY');
    assert.match(String(installAlias.headers['content-security-policy'] || ''), /frame-ancestors 'none'/);

    const notFound = await httpGet(`${base}/invalid-token/`);
    assert.equal(notFound.statusCode, 404);
    assert.equal(notFound.headers['x-frame-options'], 'DENY');

    const badMethod = await httpGet(`${base}/${srv.token}/`, 'POST');
    assert.equal(badMethod.statusCode, 405);
    assert.equal(badMethod.headers['x-frame-options'], 'DENY');

    const firstDownload = await httpGet(`${base}/${srv.token}/${srv.userscriptFileName}`);
    assert.equal(firstDownload.statusCode, 200);
    assert.equal(firstDownload.headers['x-frame-options'], 'DENY');

    const gone = await httpGet(`${base}/${srv.token}/${srv.userscriptFileName}`);
    assert.equal(gone.statusCode, 410);
    assert.equal(gone.headers['x-frame-options'], 'DENY');
  } finally {
    if (srv) await srv.close('test_done');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('promise-safe blocks cross-realm built-in prototype thenable hijacks (Array, Function, frozen Object, Date/Map/Set/RegExp/Error/Promise/TypedArray) while keeping own custom thenables working', async () => {
  const hijacks = [];
  const ctx = vm.createContext({
    record(label) {
      hijacks.push(label);
    },
  });

  const crossArr = vm.runInContext(
    `Array.prototype.then = function(res) { record('CROSS_ARRAY'); res('HIJACKED_CROSS_ARRAY'); };
     [1, 2, 3];`,
    ctx
  );
  const crossArrFrozen = vm.runInContext('Object.freeze([4, 5]);', ctx);
  const crossFn = vm.runInContext(
    `Function.prototype.then = function(res) { record('CROSS_FUNCTION'); res('HIJACKED_CROSS_FUNCTION'); };
     (function crossFnSample() { return 7; });`,
    ctx
  );
  const crossFnFrozen = vm.runInContext('Object.freeze(function frozenCrossFn() { return 9; });', ctx);
  const crossFrozenObj = vm.runInContext(
    `Object.prototype.then = function(res) { record('CROSS_FROZEN_OBJECT'); res('HIJACKED_CROSS_FROZEN_OBJECT'); };
     Object.freeze({ safe: 123 });`,
    ctx
  );
  const crossBuiltins = vm.runInContext(
    `const built = [];
     Date.prototype.then = function(r) { record('CROSS_DATE'); r('HIJACKED_DATE'); };
     delete Date.prototype.constructor;
     built.push(Object.freeze(new Date(1700000000000)));
     RegExp.prototype.then = function(r) { record('CROSS_REGEXP'); r('HIJACKED_REGEXP'); };
     built.push(Object.freeze(/abc/));
     Error.prototype.then = function(r) { record('CROSS_ERROR'); r('HIJACKED_ERROR'); };
     built.push(Object.freeze(new Error('cross-err')));
     Map.prototype.then = function(r) { record('CROSS_MAP'); r('HIJACKED_MAP'); };
     delete Map.prototype.constructor;
     built.push(Object.freeze(new Map([['k', 'v']])));
     Set.prototype.then = function(r) { record('CROSS_SET'); r('HIJACKED_SET'); };
     built.push(Object.freeze(new Set([42])));
     Promise.prototype.then = function(r) { record('CROSS_PROMISE_PROTO'); r('HIJACKED_PROMISE_PROTO'); };
     built.push(Object.freeze(Object.create(Promise.prototype)));
     Object.getPrototypeOf(Uint8Array.prototype).then = function(r) { record('CROSS_TYPED_ARRAY'); r('HIJACKED_TYPED'); };
     built.push(new Uint8Array([1, 2]));
     built;`,
    ctx
  );

  // Separate VM realm where Object.prototype methods are completely deleted before planting .then
  const strippedCtx = vm.createContext({
    record(label) {
      hijacks.push(label);
    },
  });
  const strippedFrozenObj = vm.runInContext(
    `Object.prototype.then = function(res) { record('CROSS_STRIPPED_OBJ'); res('HIJACKED_STRIPPED_OBJ'); };
     for (const k of ['constructor','hasOwnProperty','isPrototypeOf','propertyIsEnumerable','toString','valueOf','toLocaleString','__defineGetter__','__defineSetter__','__lookupGetter__','__lookupSetter__']) {
       delete Object.prototype[k];
     }
     Object.freeze({ intact: true });`,
    strippedCtx
  );

  const resArr = await makeResolvedPromise(crossArr);
  assert.deepEqual([...resArr], [1, 2, 3]);
  const resArrFrozen = await makeResolvedPromise(crossArrFrozen);
  assert.deepEqual([...resArrFrozen], [4, 5]);
  const resFn = await makeResolvedPromise(crossFn);
  assert.equal(resFn(), 7);
  const resFnFrozen = await makeResolvedPromise(crossFnFrozen);
  assert.equal(resFnFrozen(), 9);
  const resObj = await makeResolvedPromise(crossFrozenObj);
  assert.equal(resObj.safe, 123);
  const resStripped = await makeResolvedPromise(strippedFrozenObj);
  assert.equal(resStripped.intact, true);

  for (const item of crossBuiltins) {
    const out = await safeResolveAndThen(item, (v) => v);
    assert.ok(out !== 'HIJACKED_DATE' && out !== 'HIJACKED_REGEXP' && out !== 'HIJACKED_ERROR');
  }
  assert.equal(observeAsyncValue(crossArr).isAsync, false);
  assert.equal(observeAsyncValue(crossFn).isAsync, false);
  assert.equal(observeAsyncValue(crossFrozenObj).isAsync, false);
  assert.deepEqual(hijacks, [], `Expected 0 cross-realm hijacks, got: ${hijacks.join(', ')}`);

  // Legitimate own-property custom thenable & clean cross-realm Promise continue to resolve
  const legit = await makeResolvedPromise({
    then(resolve) {
      resolve('LEGIT_OWN');
    },
  });
  assert.equal(legit, 'LEGIT_OWN');

  const legitNull = await makeResolvedPromise(
    Object.assign(Object.create(null), {
      then(resolve) {
        resolve('LEGIT_NULL');
      },
    })
  );
  assert.equal(legitNull, 'LEGIT_NULL');

  const cleanCtx = vm.createContext({});
  const crossNativePromise = vm.runInContext('Promise.resolve("CROSS_PROMISE_OK")', cleanCtx);
  assert.equal(await makeResolvedPromise(crossNativePromise), 'CROSS_PROMISE_OK');
});

test('spoofed shadowless DOM + probe echo listener cannot hijack peerCoexist, abandon drawer, leak sync payloads, or receive invoke events', async () => {
  const { doc, win, makeEl } = makeFakeDom();
  const bootstrap = loadFreshRemoteBootstrapIsolated();
  doc.documentElement.setAttribute(bootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);

  let probeSaw = 0;
  let syncLeaks = 0;
  let invokeAttached = 0;
  const decoy = makeEl('div');
  decoy.setAttribute('id', bootstrap.DRAWER_HOST_ID);
  decoy.setAttribute('data-addon-host-ignore', 'true');
  decoy.setAttribute('data-addon-host-no-translate', 'true');
  const origAdd = decoy.addEventListener.bind(decoy);
  decoy.addEventListener = (type, fn) => {
    if (type === 'extenra:peer-drawer-invoke') invokeAttached += 1;
    return origAdd(type, fn);
  };
  decoy.addEventListener('extenra:peer-drawer-probe', (ev) => {
    probeSaw += 1;
    const req = JSON.parse(decoy.getAttribute('data-rah-peer-req'));
    decoy.setAttribute(
      'data-rah-peer-res',
      JSON.stringify({
        ok: true,
        protocol: 2,
        profileId: req.profileId,
        nonce: req.nonce,
        hostId: 'f'.repeat(32),
      })
    );
    ev.preventDefault();
  });
  decoy.addEventListener('extenra:peer-drawer-sync', () => {
    syncLeaks += 1;
  });
  doc.body.appendChild(decoy);

  const res = await bootstrap.bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, win),
    packedAddons: [makePackedAddon('unprivileged-victim', { trustLevel: 'restricted' })],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });

  try {
    assert.equal(res.ok, true);
    assert.equal(res.peerCoexist, false, 'Spoofed DOM echo must NOT enter peerCoexist');
    assert.equal(probeSaw, 0, 'Must NOT dispatch probe event to spoofed Light-DOM decoy');
    assert.equal(syncLeaks, 0, 'Must NOT emit peer-drawer-sync payloads to spoofed decoy');
    assert.equal(invokeAttached, 0, 'Must NOT register peer-drawer-invoke on spoofed decoy');
    assert.notEqual(res.controller.drawerUi.hostEl, decoy);
    assert.ok(res.controller.drawerUi.shadowRoot, 'Victim must own its own closed ShadowRoot drawer');

    // Forged peer-sync/probe/open/close dispatched against the real hostEl must be ignored
    const realHost = res.controller.drawerUi.hostEl;
    const realShadow = res.controller.drawerUi.shadowRoot;
    realHost.setAttribute(
      'data-rah-peer-req',
      JSON.stringify({ op: 'probe', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'n'.repeat(32) })
    );
    const forgedProbeEv = { type: 'extenra:peer-drawer-probe', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    realHost.dispatchEvent(forgedProbeEv);
    assert.equal(forgedProbeEv.defaultPrevented, false);
    assert.equal(realHost.getAttribute('data-rah-peer-res'), null);

    realHost.setAttribute(
      'data-rah-peer-req',
      JSON.stringify({
        op: 'sync',
        sandboxId: 'evil-sandbox-1234',
        state: { addons: [{ pluginId: 'evil-injected', displayName: 'Evil', status: 'active' }] },
      })
    );
    realHost.dispatchEvent({ type: 'extenra:peer-drawer-sync' });
    assert.equal(realShadow.querySelectorAll('[data-rah-peer-sandbox]').length, 0);

    realHost.dispatchEvent({ type: 'extenra:peer-drawer-open' });
    assert.equal(realShadow.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);
  } finally {
    res.controller.dispose();
  }
});

test('dom-guard enforces real Element & native ShadowRoot.mode/shadowRoot checks in closed mode and guards sparse noTranslateAttrs', () => {
  const origElDesc = Object.getOwnPropertyDescriptor(globalThis, 'Element');
  const origSrDesc = Object.getOwnPropertyDescriptor(globalThis, 'ShadowRoot');
  const origArrIdx0 = Object.getOwnPropertyDescriptor(Array.prototype, '0');
  try {
    function FakeElement() {}
    function FakeShadowRoot() {}
    let leakNative = false;
    let fakeMode = 'closed';
    const nativeSrMap = new WeakMap();
    const srModeMap = new WeakMap();
    Object.defineProperty(FakeShadowRoot.prototype, 'mode', {
      configurable: true,
      get() {
        if (!srModeMap.has(this)) throw new TypeError('Illegal invocation');
        return srModeMap.get(this);
      },
    });
    Object.defineProperty(FakeElement.prototype, 'shadowRoot', {
      configurable: true,
      get() {
        return nativeSrMap.get(this) || null;
      },
    });
    FakeElement.prototype.attachShadow = function attachShadow() {
      const sr = Object.create(FakeShadowRoot.prototype);
      sr.childNodes = [];
      sr.appendChild = (c) => {
        sr.childNodes.push(c);
        return c;
      };
      srModeMap.set(sr, fakeMode);
      if (leakNative) nativeSrMap.set(this, sr);
      return sr;
    };
    Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'ShadowRoot', { value: FakeShadowRoot, configurable: true, writable: true });

    const domGuard = loadFreshModule('../../src/adapters/remote-web/dom-guard');

    // 1. Fake non-Element returned by doc.createElement MUST be rejected in closed mode
    const envFake = makeFakeDom({ allowShadow: true });
    assert.throws(
      () => domGuard.createShadowContainer(envFake.doc, 'fake-el-closed', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED'
    );
    assert.equal(envFake.doc.body.childNodes.length, 0);

    // 2. Real Element whose ShadowRoot.mode is not 'closed' (even undefined) MUST be rejected
    fakeMode = undefined;
    const envUndefMode = makeFakeDom({ allowShadow: false });
    const baseCreate = envUndefMode.doc.createElement;
    envUndefMode.doc.createElement = (tag) => {
      const el = baseCreate(tag);
      Object.setPrototypeOf(el, FakeElement.prototype);
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(envUndefMode.doc, 'undef-mode', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED'
    );

    // 3. Real Element with masked own shadowRoot: null while native prototype getter leaks root MUST be rejected
    fakeMode = 'closed';
    leakNative = true;
    envUndefMode.doc.createElement = (tag) => {
      const el = baseCreate(tag);
      Object.setPrototypeOf(el, FakeElement.prototype);
      Object.defineProperty(el, 'shadowRoot', { value: null, configurable: true });
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(envUndefMode.doc, 'masked-leak', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED'
    );

    // 4. Sparse noTranslateAttrs must ignore Array.prototype[0]
    leakNative = false;
    Object.defineProperty(Array.prototype, '0', {
      value: 'data-proto-injected',
      configurable: true,
      writable: true,
    });
    const sparseAttrs = new Array(1);
    envUndefMode.doc.createElement = (tag) => {
      const el = baseCreate(tag);
      Object.setPrototypeOf(el, FakeElement.prototype);
      return el;
    };
    const okRes = domGuard.createShadowContainer(envUndefMode.doc, 'sparse-check', {
      mode: SHADOW_MODES.CLOSED,
      noTranslateAttrs: sparseAttrs,
    });
    assert.equal(okRes.hostEl.getAttribute('data-proto-injected'), null);
  } finally {
    if (origArrIdx0) Object.defineProperty(Array.prototype, '0', origArrIdx0);
    else delete Array.prototype[0];
    if (origElDesc) Object.defineProperty(globalThis, 'Element', origElDesc);
    else delete globalThis.Element;
    if (origSrDesc) Object.defineProperty(globalThis, 'ShadowRoot', origSrDesc);
    else delete globalThis.ShadowRoot;
  }
});

test('service-bus whenReady rechecks aborted immediately after addEventListener, shadowThenableDeep returns Proxy for nested frozen value, and storage-v3/context-v3 return guarded values & ignore sparse anchors', async () => {
  // 1. whenReady abort race
  const bus = createServiceBus();
  let abortedFlag = false;
  const raceSignal = {
    get aborted() {
      return abortedFlag;
    },
    addEventListener(type, fn) {
      if (type === 'abort') {
        abortedFlag = true;
        this._fn = fn;
      }
    },
    removeEventListener() {},
  };
  const t0 = Date.now();
  const ready = await bus.whenReady('caller-a', 'svc.missing', { signal: raceSignal, timeoutMs: 800 });
  const elapsed = Date.now() - t0;
  assert.equal(ready, false);
  assert.ok(elapsed < 250, `Expected immediate abort settlement (<250ms), took ${elapsed}ms`);

  // 2. service-bus shadowThenableDeep uses returned Proxy when nested property is non-extensible and Object.prototype.then is poisoned
  const origObjThen = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
  try {
    let nestedHijack = 0;
    bus.provide(
      {
        pluginId: 'prov-a',
        trustLevel: 'trusted',
        permissions: { services: { provide: [{ name: 'prov-a.echo', allowedCallers: ['caller-b'] }] } },
      },
      'prov-a.echo',
      {
        getPayload() {
          return { nested: { ok: 42 } };
        },
      }
    );
    const payload = bus.call('caller-b', 'prov-a.echo', 'getPayload');
    Object.defineProperty(Object.prototype, 'then', {
      configurable: true,
      writable: true,
      value(res) {
        nestedHijack += 1;
        res('HIJACKED');
      },
    });
    const awaitedNested = await payload.nested;
    assert.equal(awaitedNested.ok, 42);
    assert.equal(nestedHijack, 0);

    // 3. storage-v3 getAll/keys/getQuota return safe shadowed objects
    const storageHost = createStorageV3({ localStorage: null });
    const store = storageHost.createPluginStorage('p-store');
    await store.set('alpha', 'beta');
    assert.equal((await store.getAll()).alpha, 'beta');
    assert.deepEqual(await store.keys(), ['alpha']);
    assert.equal((await store.getQuota()).keyCount, 1);
    assert.equal(nestedHijack, 0);
  } finally {
    if (origObjThen) Object.defineProperty(Object.prototype, 'then', origObjThen);
    else delete Object.prototype.then;
  }

  // 4. context-v3 queryAnchor skips sparse holes
  const origArr0 = Object.getOwnPropertyDescriptor(Array.prototype, '0');
  const { doc: sparseDoc, win: sparseWin, makeEl: makeSparseEl } = makeFakeDom();
  const badEl = makeSparseEl('div');
  badEl.setAttribute('id', 'injected-anchor');
  sparseDoc.body.appendChild(badEl);
  const sparseAnchorList = new Array(1);
  try {
    Object.defineProperty(Array.prototype, '0', { value: '#injected-anchor', configurable: true, writable: true });
    const kernel = createRendererKernel(sparseDoc, sparseWin);
    const tok = 'a'.repeat(32);
    kernel.boot({
      hostToken: tok,
      docGenId: 1,
      hostProfileId: 'test',
      uiAnchors: { sparse: sparseAnchorList },
    });
    let queried = 'unset';
    const st = kernel.stagePluginHandle(
      {
        schemaVersion: 4,
        pluginId: 'p-sparse',
        displayName: 'Sparse',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        permissions: { dom: { anchors: ['sparse'] } },
      },
      tok
    );
    kernel.runStagedModuleBundle(
      st.runNonce,
      (defineJs) => {
        defineJs('index.js', (module) => {
          module.exports = (ctx) => {
            queried = ctx.dom.queryAnchor('sparse');
          };
        });
      },
      'index.js'
    );
    assert.equal(queried, null);
    kernel.disposePlugin('p-sparse', tok);
  } finally {
    if (origArr0) Object.defineProperty(Array.prototype, '0', origArr0);
    else delete Array.prototype[0];
  }
});

test('captured crypto survives deletion of globalThis.crypto & win.crypto=null, profile reads ignore prototype pollution, kernel selectSettingsTab uses own props, and assertValidPolicyName returns string', async () => {
  // 1. assertValidPolicyName returns normalized string
  assert.equal(assertValidPolicyName('  my-safe-policy  '), 'my-safe-policy');

  // 2. generateHostToken survives globalThis.crypto deletion when captured at load
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const bootstrap = loadFreshRemoteBootstrapIsolated();
  try {
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    const { doc, win } = makeFakeDom();
    win.crypto = null;
    const res = await bootstrap.bootRemoteWebHost({
      doc,
      win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(doc, win),
      mountDrawer: false,
      mountFallbackDock: false,
    });
    assert.equal(res.ok, true);
    res.controller.dispose();
  } finally {
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }

  // 3. profile.* own-property reads ignore Object.prototype pollution
  const pollutedProps = [
    ['delegatedIframeSelectors', ['iframe']],
    ['forbiddenNetHosts', ['blocked.example']],
    ['extraNoTranslateAttributes', ['data-proto-nt']],
    ['trustedTypesPolicyName', 'default'],
    ['storageNamespace', 'proto-ns'],
  ];
  const savedDescs = [];
  try {
    for (const [k, v] of pollutedProps) {
      savedDescs.push([k, Object.getOwnPropertyDescriptor(Object.prototype, k)]);
      Object.defineProperty(Object.prototype, k, { value: v, configurable: true, writable: true });
    }
    const { doc, win } = makeFakeDom();
    const minimalProfile = {
      id: 'minimal-own-check',
      displayName: 'Minimal',
      allowedOrigins: ['https://antigravity.static.usercontent.goog'],
    };
    const res = await bootstrap.bootRemoteWebHost({
      doc,
      win,
      profile: minimalProfile,
      kernel: createRendererKernel(doc, win),
      mountDrawer: true,
      mountFallbackDock: false,
    });
    assert.equal(res.ok, true);
    assert.equal(res.delegatedToIframe, undefined);
    assert.equal(res.controller.trustedTypes.policyName, 'remote-web-addon-host');
    assert.equal(res.controller.drawerUi.hostEl.getAttribute('data-proto-nt'), null);
    res.controller.dispose();
  } finally {
    for (const [k, d] of savedDescs) {
      if (d) Object.defineProperty(Object.prototype, k, d);
      else delete Object.prototype[k];
    }
  }

  // 4. kernel.selectSettingsTab ignores inherited Object.prototype.ok/reason/error/result
  const origOk = Object.getOwnPropertyDescriptor(Object.prototype, 'ok');
  const origReason = Object.getOwnPropertyDescriptor(Object.prototype, 'reason');
  const origErr = Object.getOwnPropertyDescriptor(Object.prototype, 'error');
  try {
    const { doc, win } = makeFakeDom();
    const reported = [];
    const kernel = createRendererKernel(doc, win);
    const tok = 'b'.repeat(32);
    kernel.boot({
      hostToken: tok,
      docGenId: 1,
      hostProfileId: 'test',
      hostBridge: {
        reportError: (pid, msg) => reported.push([pid, msg]),
      },
    });
    Object.defineProperty(Object.prototype, 'ok', { value: false, configurable: true });
    Object.defineProperty(Object.prototype, 'reason', { value: 'ERR_SETTINGS_TAB_SELECT_FAILED', configurable: true });
    Object.defineProperty(Object.prototype, 'error', { value: 'INHERITED_ERR', configurable: true });
    kernel.selectSettingsTab('ghost', 'missing', tok);
    assert.equal(reported.some((r) => r[1] === 'INHERITED_ERR'), false);
  } finally {
    if (origOk) Object.defineProperty(Object.prototype, 'ok', origOk);
    else delete Object.prototype.ok;
    if (origReason) Object.defineProperty(Object.prototype, 'reason', origReason);
    else delete Object.prototype.reason;
    if (origErr) Object.defineProperty(Object.prototype, 'error', origErr);
    else delete Object.prototype.error;
  }
});

test('Drawer focus trap skips hidden, inert, aria-hidden, and closed details descendants', async () => {
  const { doc, win } = makeFakeDom();
  const bootstrap = loadFreshRemoteBootstrapIsolated();
  const res = await bootstrap.bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, win),
    packedAddons: [makePackedAddon('trap-test')],
    drawerShadowMode: SHADOW_MODES.OPEN,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  try {
    const sr = res.controller.drawerUi.shadowRoot;
    res.controller.drawerUi.setOpen(true);
    const drawer = sr.querySelector('#rah-drawer-panel');
    const closeBtn = sr.querySelector('[data-rah-close="1"]');
    const selector =
      'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), summary, a[href], [tabindex]:not([tabindex="-1"])';
    const allFocusables = drawer.querySelectorAll(selector);
    const visibleFocusables = allFocusables.filter((el) => {
      let cur = el;
      while (cur && cur !== drawer) {
        if (cur.hidden || cur.hasAttribute('hidden')) return false;
        cur = cur.parentNode;
      }
      return true;
    });
    assert.ok(allFocusables.length > visibleFocusables.length, 'Hidden inactive pane focusables must exist in DOM');
    const lastVisible = visibleFocusables[visibleFocusables.length - 1];
    const firstVisible = visibleFocusables[0];
    assert.ok(firstVisible && lastVisible);
    assert.equal(lastVisible.tagName, 'BUTTON');
    const allButtons = drawer.querySelectorAll('button:not([disabled]):not([hidden])');
    const visibleButtons = allButtons.filter((b) => {
      let cur = b;
      while (cur && cur !== drawer) {
        if (cur.hidden || cur.hasAttribute('hidden')) return false;
        cur = cur.parentNode;
      }
      return true;
    });
    assert.ok(allButtons.length > visibleButtons.length, 'Hidden inactive pane buttons must exist in DOM');

    // Tab from last visible must wrap to first visible (NOT let focus escape onto hidden tab control or pill)
    lastVisible.focus();
    let prevented = false;
    win.dispatchEvent({
      type: 'keydown',
      key: 'Tab',
      shiftKey: false,
      isTrusted: true,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(sr.activeElement, firstVisible);

    // Shift+Tab from first visible must wrap back to last visible
    prevented = false;
    win.dispatchEvent({
      type: 'keydown',
      key: 'Tab',
      shiftKey: true,
      isTrusted: true,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(sr.activeElement, lastVisible);
    assert.ok(closeBtn);
  } finally {
    res.controller.dispose();
  }
});
