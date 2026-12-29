'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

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
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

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

test('remote-lan-server sends X-Frame-Options: DENY on all responses, frame-ancestors none on landing HTML, and Korean wrapping CSS', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0497', async () => {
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
}));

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
        } catch (rmErr) {
          process.stderr.write(`[test-cleanup-warn] ${rmErr && rmErr.message ? rmErr.message : String(rmErr)}\n`);
        }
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

test('promise-safe blocks foreign built-in prototype thenable hijacks (Array, Function, frozen Object, Date/Map/Set/RegExp/Error/Promise/TypedArray) while keeping own custom thenables working', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0498', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0598'], async () => {
  const hijacks = [];
  const record = (label) => {
    hijacks.push(label);
  };
  const cloneForeignProto = (sourceProto, { dropConstructor = false, parentProto = null, tag } = {}) => {
    const proto = Object.create(parentProto);
    for (const key of Reflect.ownKeys(sourceProto)) {
      if (dropConstructor && key === 'constructor') continue;
      if (key === 'then') continue;
      const desc = Object.getOwnPropertyDescriptor(sourceProto, key);
      if (desc) Object.defineProperty(proto, key, desc);
    }
    if (tag) Object.defineProperty(proto, Symbol.toStringTag, { value: tag, configurable: true });
    return proto;
  };

  const foreignObjProto = cloneForeignProto(Object.prototype);
  foreignObjProto.then = function (res) { record('FOREIGN_FROZEN_OBJECT'); res('HIJACKED_CROSS_FROZEN_OBJECT'); };
  const foreignFrozenObj = Object.freeze(Object.setPrototypeOf({ safe: 123 }, foreignObjProto));

  const strippedForeignObjProto = Object.create(null);
  strippedForeignObjProto.then = function (res) { record('FOREIGN_STRIPPED_OBJ'); res('HIJACKED_STRIPPED_OBJ'); };
  const strippedFrozenObj = Object.freeze(Object.setPrototypeOf({ intact: true }, strippedForeignObjProto));

  const foreignArrProto = cloneForeignProto(Array.prototype, { parentProto: foreignObjProto });
  foreignArrProto.then = function (res) { record('FOREIGN_ARRAY'); res('HIJACKED_CROSS_ARRAY'); };
  const crossArr = Object.setPrototypeOf([1, 2, 3], foreignArrProto);
  const crossArrFrozen = Object.freeze(Object.setPrototypeOf([4, 5], foreignArrProto));

  const foreignDateProto = cloneForeignProto(Date.prototype, { dropConstructor: true, parentProto: foreignObjProto });
  foreignDateProto.then = function (r) { record('FOREIGN_DATE'); r('HIJACKED_DATE'); };
  const foreignRegExpProto = cloneForeignProto(RegExp.prototype, { parentProto: foreignObjProto });
  foreignRegExpProto.then = function (r) { record('FOREIGN_REGEXP'); r('HIJACKED_REGEXP'); };
  const foreignErrorProto = Object.create(foreignObjProto);
  Object.defineProperty(foreignErrorProto, 'message', { value: '', writable: true, enumerable: false, configurable: true });
  foreignErrorProto.then = function (r) { record('FOREIGN_ERROR'); r('HIJACKED_ERROR'); };
  const foreignMapProto = cloneForeignProto(Map.prototype, { dropConstructor: true, parentProto: foreignObjProto });
  foreignMapProto.then = function (r) { record('FOREIGN_MAP'); r('HIJACKED_MAP'); };
  const foreignSetProto = cloneForeignProto(Set.prototype, { parentProto: foreignObjProto });
  foreignSetProto.then = function (r) { record('FOREIGN_SET'); r('HIJACKED_SET'); };
  const foreignPromiseProto = cloneForeignProto(Promise.prototype, { parentProto: foreignObjProto });
  foreignPromiseProto.then = function (r) { record('FOREIGN_PROMISE_PROTO'); r('HIJACKED_PROMISE_PROTO'); };
  const foreignTypedArrayProto = cloneForeignProto(Object.getPrototypeOf(Uint8Array.prototype), { parentProto: foreignObjProto });
  foreignTypedArrayProto.then = function (r) { record('FOREIGN_TYPED_ARRAY'); r('HIJACKED_TYPED'); };
  const foreignUint8Proto = cloneForeignProto(Uint8Array.prototype, { parentProto: foreignTypedArrayProto });

  const crossBuiltins = [
    { value: Object.freeze(Object.setPrototypeOf(new Date(1700000000000), foreignDateProto)), forbidden: 'HIJACKED_DATE', check: (v) => v.getTime() === 1700000000000 },
    { value: Object.freeze(Object.setPrototypeOf(/abc/, foreignRegExpProto)), forbidden: 'HIJACKED_REGEXP', check: (v) => v.source === 'abc' },
    { value: Object.freeze(Object.setPrototypeOf(new Error('cross-err'), foreignErrorProto)), forbidden: 'HIJACKED_ERROR', check: (v) => v.message === 'cross-err' },
    { value: Object.freeze(Object.setPrototypeOf(new Map([['k', 'v']]), foreignMapProto)), forbidden: 'HIJACKED_MAP', check: (v) => v.get('k') === 'v' },
    { value: Object.freeze(Object.setPrototypeOf(new Set([42]), foreignSetProto)), forbidden: 'HIJACKED_SET', check: (v) => v.has(42) === true },
    { value: Object.freeze(Object.create(foreignPromiseProto)), forbidden: 'HIJACKED_PROMISE_PROTO', check: (v) => typeof v === 'object' && v !== null },
    { value: Object.setPrototypeOf(new Uint8Array([1, 2]), foreignUint8Proto), forbidden: 'HIJACKED_TYPED', check: (v) => v[0] === 1 && v[1] === 2 },
  ];

  const resArr = await makeResolvedPromise(crossArr);
  assert.deepEqual([...resArr], [1, 2, 3]);
  const resArrFrozen = await makeResolvedPromise(crossArrFrozen);
  assert.deepEqual([...resArrFrozen], [4, 5]);
  const resObj = await makeResolvedPromise(foreignFrozenObj);
  assert.equal(resObj.safe, 123);
  const resStripped = await makeResolvedPromise(strippedFrozenObj);
  assert.equal(resStripped.intact, true);

  const allForbidden = crossBuiltins.map((entry) => entry.forbidden);
  for (const entry of crossBuiltins) {
    const out = await safeResolveAndThen(entry.value, (v) => v);
    assert.equal(allForbidden.includes(out), false, `Forbidden hijack returned: ${String(out)}`);
    assert.equal(entry.check(out), true, `Built-in value lost semantics for ${entry.forbidden}`);
  }
  assert.equal(observeAsyncValue(crossArr).isAsync, false);
  assert.equal(observeAsyncValue(foreignFrozenObj).isAsync, false);
  assert.deepEqual(hijacks, [], `Expected 0 foreign-prototype hijacks, got: ${hijacks.join(', ')}`);

  // Test poisoned Function.prototype.then in an isolated Node process (real cross-realm V8 check runs in Chromium iframe E2E)
  const fnRes = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromThen = Promise.prototype.then;
const ps = require(payload.promiseSafePath);
const origFnThen = Object.getOwnPropertyDescriptor(Function.prototype, 'then');
let fnHijacks = 0;
Function.prototype.then = function(res) { fnHijacks += 1; res('HIJACKED_FUNCTION'); };
const restore = () => {
  if (origFnThen) Object.defineProperty(Function.prototype, 'then', origFnThen);
  else delete Function.prototype.then;
};
const sampleFn = function crossFnSample() { return 7; };
const frozenFn = Object.freeze(function frozenCrossFn() { return 9; });
const obsAsync = ps.observeAsyncValue(sampleFn).isAsync;
origPromThen.call(ps.makeResolvedPromise(sampleFn), (r1) => {
  origPromThen.call(ps.makeResolvedPromise(frozenFn), (r2) => {
    restore();
    process.stdout.write(JSON.stringify({ obsAsync, v1: r1(), v2: r2(), fnHijacks }) + '\\n');
  }, (err) => { restore(); process.stderr.write(String(err) + '\\n'); process.exit(1); });
}, (err) => { restore(); process.stderr.write(String(err) + '\\n'); process.exit(1); });
`,
    { promiseSafePath: path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js') }
  );
  assert.equal(fnRes.obsAsync, false);
  assert.equal(fnRes.v1, 7);
  assert.equal(fnRes.v2, 9);
  assert.equal(fnRes.fnHijacks, 0);

  // Legitimate own-property custom thenable & clean native Promise continue to resolve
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
  assert.equal(await makeResolvedPromise(Promise.resolve('NATIVE_PROMISE_OK')), 'NATIVE_PROMISE_OK');
}));

test('spoofed shadowless DOM + probe echo listener cannot hijack peerCoexist, abandon drawer, leak sync payloads, or receive invoke events', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0499', async () => {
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
}));

test('dom-guard enforces real Element & native ShadowRoot.mode/shadowRoot checks in closed mode and guards sparse noTranslateAttrs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0500', () => {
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
}));

test('service-bus whenReady rechecks aborted immediately after addEventListener, shadowThenableDeep returns Proxy for nested frozen value, and storage-v3/context-v3 return guarded values & ignore sparse anchors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0501', async () => {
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
}));

test('captured crypto survives deletion of globalThis.crypto & win.crypto=null, profile reads ignore prototype pollution, kernel selectSettingsTab uses own props, and assertValidPolicyName returns string', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0502', async () => {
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
        docGenId: 1,
        setPortalClaim: () => ({ ok: true }),
        saveSettings: async () => ({ ok: true }),
        ping: async () => ({ ok: true }),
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
}));

test('Drawer focus trap skips hidden, inert, aria-hidden, and closed details descendants', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0503', async () => {
  const { doc, win, makeEl } = makeFakeDom();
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

    // Append inert, aria-hidden="true", and closed <details> subtrees with focusable buttons
    const inertWrap = makeEl('div');
    inertWrap.inert = true;
    inertWrap.setAttribute('inert', '');
    const inertBtn = makeEl('button');
    inertBtn.setAttribute('data-test-inert', '1');
    inertBtn.textContent = 'Inert Button';
    inertWrap.appendChild(inertBtn);
    drawer.appendChild(inertWrap);

    const ariaHiddenWrap = makeEl('div');
    ariaHiddenWrap.setAttribute('aria-hidden', 'true');
    const ariaHiddenBtn = makeEl('button');
    ariaHiddenBtn.setAttribute('data-test-aria-hidden', '1');
    ariaHiddenBtn.textContent = 'Aria Hidden Button';
    ariaHiddenWrap.appendChild(ariaHiddenBtn);
    drawer.appendChild(ariaHiddenWrap);

    const closedDetails = makeEl('details');
    closedDetails.open = false;
    const detailsSummary = makeEl('summary');
    detailsSummary.setAttribute('data-test-summary', '1');
    detailsSummary.textContent = 'Toggle Details';
    const closedDetailsBtn = makeEl('button');
    closedDetailsBtn.setAttribute('data-test-closed-detail', '1');
    closedDetailsBtn.textContent = 'Hidden Detail Button';
    closedDetails.appendChild(detailsSummary);
    closedDetails.appendChild(closedDetailsBtn);
    drawer.appendChild(closedDetails);

    const selector =
      'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), summary, a[href], [tabindex]:not([tabindex="-1"])';
    const allFocusables = drawer.querySelectorAll(selector);
    const visibleFocusables = allFocusables.filter((el) => {
      if (el.getAttribute('tabindex') === '-1') return false;
      let cur = el;
      let prev = null;
      while (cur && cur !== drawer) {
        if (cur.hidden || cur.inert || cur.hasAttribute('hidden') || cur.hasAttribute('inert')) return false;
        if (cur.getAttribute('aria-hidden') === 'true') return false;
        if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
        if (cur.tagName === 'DETAILS' && prev && !cur.open && !cur.hasAttribute('open') && prev.tagName !== 'SUMMARY') {
          return false;
        }
        prev = cur;
        cur = cur.parentNode;
      }
      return true;
    });
    const describeEl = (el) => (el ? `${el.tagName}:${el.textContent || el.getAttribute('data-test-summary') || ''}` : 'null');
    assert.ok(allFocusables.length > visibleFocusables.length, 'Hidden inactive pane focusables must exist in DOM');
    assert.equal(visibleFocusables.includes(inertBtn), false);
    assert.equal(visibleFocusables.includes(ariaHiddenBtn), false);
    assert.equal(visibleFocusables.includes(closedDetailsBtn), false);
    assert.equal(visibleFocusables.includes(detailsSummary), true);
    const lastVisible = visibleFocusables[visibleFocusables.length - 1];
    const firstVisible = visibleFocusables[0];
    assert.ok(firstVisible && lastVisible);
    assert.ok(lastVisible === detailsSummary, `Expected last visible ${describeEl(detailsSummary)}, got ${describeEl(lastVisible)}`);

    // Walk forward through the entire drawer via Tab and ensure inert, aria-hidden, and closed details buttons are skipped
    firstVisible.focus();
    const visitedForward = [sr.activeElement];
    for (let i = 0; i < visibleFocusables.length; i += 1) {
      let stepPrevented = false;
      win.dispatchEvent({
        type: 'keydown',
        key: 'Tab',
        shiftKey: false,
        isTrusted: true,
        preventDefault() {
          stepPrevented = true;
        },
      });
      assert.equal(stepPrevented, true);
      visitedForward.push(sr.activeElement);
    }
    assert.equal(visitedForward.includes(inertBtn), false, 'Tab must skip button inside inert subtree');
    assert.equal(visitedForward.includes(ariaHiddenBtn), false, 'Tab must skip button inside aria-hidden="true" subtree');
    assert.equal(visitedForward.includes(closedDetailsBtn), false, 'Tab must skip button inside closed <details>');
    assert.equal(visitedForward.includes(detailsSummary), true, 'Tab must reach <summary> of closed <details>');
    assert.ok(
      visitedForward[visitedForward.length - 1] === firstVisible,
      `Tab must wrap back to ${describeEl(firstVisible)}, got ${describeEl(visitedForward[visitedForward.length - 1])}`
    );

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
    assert.ok(sr.activeElement === firstVisible, `Expected wrap to ${describeEl(firstVisible)}, got ${describeEl(sr.activeElement)}`);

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
    assert.ok(sr.activeElement === lastVisible, `Expected Shift+Tab wrap to ${describeEl(lastVisible)}, got ${describeEl(sr.activeElement)}`);
    assert.notEqual(sr.activeElement, inertBtn);
    assert.notEqual(sr.activeElement, ariaHiddenBtn);
    assert.notEqual(sr.activeElement, closedDetailsBtn);
    assert.ok(closeBtn);
  } finally {
    res.controller.dispose();
  }
}));
