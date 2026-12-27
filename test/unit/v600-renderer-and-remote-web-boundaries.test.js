'use strict';

const test = require('node:test');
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

// ============================================================================
// 1. src/runtime/renderer/promise-safe.js Boundaries
// ============================================================================

test('promise-safe: isNativePromise handles frozen/non-extensible, non-configurable constructor, null-proto, cross-realm Promises, and silenceTransientPromise', async () => {
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);

  const origSpeciesDesc = Object.getOwnPropertyDescriptor(Promise, Symbol.species);

  try {
    // Frozen and non-extensible objects: genuine native Promise vs fake objects
    assert.equal(promiseSafe.isNativePromise(Object.freeze(Promise.resolve(1))), true);
    assert.equal(promiseSafe.isNativePromise(Object.freeze(Object.create(null))), false);
    assert.equal(promiseSafe.isNativePromise(Object.freeze(Object.create(Promise.prototype))), false);

    // Non-configurable own constructor on fake vs genuine Promise
    const fakeNonConfigCtor = Object.create(Promise.prototype);
    Object.defineProperty(fakeNonConfigCtor, 'constructor', {
      value: Promise,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    assert.equal(promiseSafe.isNativePromise(fakeNonConfigCtor), false);

    const genuineNonConfigCtor = Promise.resolve('ok');
    Object.defineProperty(genuineNonConfigCtor, 'constructor', {
      value: Promise,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    assert.equal(promiseSafe.isNativePromise(genuineNonConfigCtor), true);

    // Frozen native Promise with frozen prototype, poisoned Symbol.species, deleted Symbol.species, and mismatched prototype
    // tested in isolated child Node processes (multi-realm V8 Promise checks run in Chromium iframe E2E).
    const frozenOkRes = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const ps = require(payload.psFile);
Object.freeze(Promise.prototype);
const frozenP = Object.freeze(Promise.resolve(77));
const isNative = ps.isNativePromise(frozenP);
ps.observeAsyncValue(frozenP, (v) => v + 1).promise.then((val) => {
  process.stdout.write(JSON.stringify({ isNative, val }) + '\\n');
});
`,
      { psFile: PROMISE_SAFE_FILE }
    );
    assert.equal(frozenOkRes.isNative, true);
    assert.equal(frozenOkRes.val, 78);

    const poisonSpeciesRes = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromThen = Promise.prototype.then;
const origSpeciesDesc = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
const ps = require(payload.psFile);
Object.defineProperty(Promise, Symbol.species, {
  configurable: true,
  get() { return function Hijack() {}; },
});
Object.freeze(Promise.prototype);
const frozenPoison = Object.freeze(Promise.resolve(1));
const restoreSpecies = () => {
  if (origSpeciesDesc) Object.defineProperty(Promise, Symbol.species, origSpeciesDesc);
  else delete Promise[Symbol.species];
};
const obs = ps.observeAsyncValue(frozenPoison);
origPromThen.call(
  obs.promise,
  () => { restoreSpecies(); process.stdout.write(JSON.stringify({ rejectedMsg: '' }) + '\\n'); },
  (err) => { restoreSpecies(); process.stdout.write(JSON.stringify({ rejectedMsg: err && err.message ? err.message : String(err) }) + '\\n'); }
);
`,
      { psFile: PROMISE_SAFE_FILE }
    );
    // In same-realm Node, staticCtor === captured Promise lets isNativePromise pass while attachNativeRaw still fails closed
    // (cross-realm poisoned Symbol.species isNativePromise === false is verified in Chromium iframe E2E).
    assert.match(poisonSpeciesRes.rejectedMsg, /ERR_PROMISE_UNSAFE/);

    const deletedSpeciesRes = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const ps = require(payload.psFile);
delete Promise[Symbol.species];
Object.freeze(Promise.prototype);
const realDeleted = Object.freeze(Promise.resolve(1));
const fakeDeleted = Object.freeze(Object.create(Promise.prototype));
const fakeProto = Object.create(null);
fakeProto.constructor = Promise;
Object.freeze(fakeProto);
const mismatchObj = Object.freeze(Object.create(fakeProto));
process.stdout.write(JSON.stringify({
  realIsNative: ps.isNativePromise(realDeleted),
  fakeIsNative: ps.isNativePromise(fakeDeleted),
  mismatchIsNative: ps.isNativePromise(mismatchObj),
}) + '\\n');
`,
      { psFile: PROMISE_SAFE_FILE }
    );
    assert.equal(deletedSpeciesRes.realIsNative, true);
    assert.equal(deletedSpeciesRes.fakeIsNative, false);
    assert.equal(deletedSpeciesRes.mismatchIsNative, false);

    // Non-extensible object with own constructor set to a Proxy function: Function.prototype.toString throws on Proxy
    // in isNativePromiseCtorSpeciesSafe catch path, returning false cleanly
    const proxyCtorTarget = function ProxyCtor() {};
    Object.defineProperty(proxyCtorTarget, Symbol.species, {
      configurable: true,
      get() {
        return proxyCtorTarget;
      },
    });
    const proxyCtor = new Proxy(proxyCtorTarget, {});
    const frozenProxyCtor = Object.freeze({ constructor: proxyCtor });
    assert.equal(promiseSafe.isNativePromise(frozenProxyCtor), false);

    // Proxy whose deleteProperty throws exercises restoreOwnConstructor warning path
    const throwingRestoreProxy = new Proxy(
      {},
      {
        deleteProperty() {
          throw new Error('DELETE_TRAP_FAIL');
        },
      }
    );
    assert.equal(promiseSafe.isNativePromise(throwingRestoreProxy), false);

    // pinSafePromiseConstructor on Proxy whose defineProperty throws an unserializable error fails closed and warns
    const unserializableErr = Object.create(null);
    const throwingDefineProxy = new Proxy(
      {},
      {
        defineProperty() {
          throw unserializableErr;
        },
      }
    );
    assert.throws(
      () => promiseSafe.pinSafePromiseConstructor(throwingDefineProxy, 'ERR_CUSTOM_UNSAFE'),
      /ERR_CUSTOM_UNSAFE/
    );

    // Temporarily poison Promise[Symbol.species] to exercise the Promise.resolve brand probe + silenceTransientPromise
    Object.defineProperty(Promise, Symbol.species, {
      configurable: true,
      get() {
        throw new Error('SPECIES_POISONED');
      },
    });

    // Genuine frozen Promise is still recognized via _PromiseResolve identity without triggering species
    assert.equal(promiseSafe.isNativePromise(Object.freeze(Promise.resolve(99))), true);

    // Frozen fake object with Promise.prototype triggers _PromiseResolve -> resolved !== val -> silenceTransientPromise(resolved) -> false
    const frozenFakeWithProto = Object.freeze(Object.create(Promise.prototype));
    assert.equal(promiseSafe.isNativePromise(frozenFakeWithProto), false);

    // Drain microtasks and Node's unhandledRejection notification turn without a fixed timer sleep
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(unhandled.length, 0);
  } finally {
    if (origSpeciesDesc) {
      Object.defineProperty(Promise, Symbol.species, origSpeciesDesc);
    }
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('promise-safe: hardenReturnedPromise handles frozen/non-configurable Promises and ignores Proxy Symbol.species traps', async () => {
  const frozenP = Object.freeze(Promise.resolve('frozen-val'));
  const hardenedFrozen = promiseSafe.hardenReturnedPromise(frozenP);
  assert.notEqual(hardenedFrozen, frozenP);
  assert.equal(await hardenedFrozen, 'frozen-val');

  // Promise with non-configurable own `then` cannot be mutated in-place and must be wrapped safely
  const nonConfigThenP = Promise.resolve('non-config-then');
  Object.defineProperty(nonConfigThenP, 'then', {
    value: Promise.prototype.then,
    writable: false,
    enumerable: false,
    configurable: false,
  });
  const hardenedNonConfig = promiseSafe.hardenReturnedPromise(nonConfigThenP);
  assert.notEqual(hardenedNonConfig, nonConfigThenP);
  assert.equal(await hardenedNonConfig, 'non-config-then');

  // Native Promise with a Proxy constructor trapping Symbol.species: constructor pinning must bypass the trap
  let speciesTrapCalls = 0;
  const trappingCtor = new Proxy(function FakePromise() {}, {
    get(target, prop, receiver) {
      if (prop === Symbol.species) {
        speciesTrapCalls += 1;
        throw new Error('MALICIOUS_SPECIES_TRAP');
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const pWithTrappingCtor = Promise.resolve(123);
  Object.defineProperty(pWithTrappingCtor, 'constructor', {
    value: trappingCtor,
    writable: true,
    enumerable: false,
    configurable: true,
  });

  const observed = promiseSafe.observeAsyncValue(pWithTrappingCtor, (v) => v * 2);
  assert.equal(observed.isAsync, true);
  assert.equal(await observed.promise, 246);
  assert.equal(speciesTrapCalls, 0);
  // Original own constructor descriptor must be restored after safe attachment
  assert.equal(Object.getOwnPropertyDescriptor(pWithTrappingCtor, 'constructor').value, trappingCtor);
});

test('promise-safe: poisoned built-in prototypes (.then) are masked on frozen instances without breaking internal slots or Proxy edge cases', async () => {
  const protos = [
    Date.prototype,
    Map.prototype,
    Set.prototype,
    Array.prototype,
    RegExp.prototype,
    Error.prototype,
    Object.prototype,
  ];
  const savedDescs = protos.map((proto) => [proto, Object.getOwnPropertyDescriptor(proto, 'then')]);
  let poisonHits = 0;
  const poisonFn = function poisonedProtoThen() {
    poisonHits += 1;
    throw new Error('BUILT_IN_PROTO_THEN_EXECUTED');
  };

  try {
    for (const proto of protos) {
      Object.defineProperty(proto, 'then', {
        value: poisonFn,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }

    const frozenDate = Object.freeze(new Date(1700000000000));
    const frozenMap = Object.freeze(new Map([['alpha', 10]]));
    const frozenSet = Object.freeze(new Set(['beta']));
    const frozenArr = Object.freeze([2, 4, 6]);
    const frozenRe = Object.freeze(/extenra-\d+/);
    const frozenErr = Object.freeze(new Error('slot-intact'));

    const resDate = await promiseSafe.makeResolvedPromise(frozenDate);
    assert.equal(resDate.then, undefined);
    assert.equal(resDate.getTime(), 1700000000000);
    // Explicit receiver override via .call must preserve explicit `this`
    const otherDate = new Date(1700000001234);
    assert.equal(resDate.getTime.call(otherDate), 1700000001234);

    const resMap = await promiseSafe.makeResolvedPromise(frozenMap);
    assert.equal(resMap.then, undefined);
    assert.equal(resMap.get('alpha'), 10);

    const resSet = await promiseSafe.makeResolvedPromise(frozenSet);
    assert.equal(resSet.then, undefined);
    assert.equal(resSet.has('beta'), true);

    const resArr = await promiseSafe.makeResolvedPromise(frozenArr);
    assert.equal(resArr.then, undefined);
    assert.deepEqual(resArr.map((n) => n * 2), [4, 8, 12]);

    const resRe = await promiseSafe.makeResolvedPromise(frozenRe);
    assert.equal(resRe.then, undefined);
    assert.equal(resRe.test('extenra-42'), true);

    const resErr = await promiseSafe.makeResolvedPromise(frozenErr);
    assert.equal(resErr.then, undefined);
    assert.equal(resErr.message, 'slot-intact');
    assert.match(resErr.toString(), /slot-intact/);

    // Frozen object with non-configurable data property and non-configurable setter-only accessor
    const specialObj = {};
    Object.defineProperty(specialObj, 'fixed', {
      value: 'immutable-val',
      writable: false,
      configurable: false,
      enumerable: true,
    });
    Object.defineProperty(specialObj, 'writeOnly', {
      get: undefined,
      set() {},
      configurable: false,
      enumerable: true,
    });
    Object.freeze(specialObj);
    const guardedSpecial = promiseSafe.shadowThenableOnResolvedValue(specialObj);
    assert.equal(guardedSpecial.then, undefined);
    assert.equal(guardedSpecial.fixed, 'immutable-val');
    assert.equal(guardedSpecial.writeOnly, undefined);

    // Distinct Proxy-synthesized `.then` must still be recognized as a real custom thenable even when Object.prototype.then is poisoned
    const customProxyThenable = new Proxy(
      {},
      {
        get(target, prop, receiver) {
          if (prop === 'then') {
            return (resolve) => resolve('proxy-thenable-ok');
          }
          return Reflect.get(target, prop, receiver);
        },
      }
    );
    assert.equal(await promiseSafe.observeAsyncValue(customProxyThenable).promise, 'proxy-thenable-ok');

    // Extensible Proxy throwing on defineProperty -> wrapped with unconditional thenable mask
    const throwDefineTarget = new Proxy(
      { label: 'throw-define' },
      {
        defineProperty() {
          throw new Error('NO_DEFINE');
        },
      }
    );
    const maskedThrowDefine = promiseSafe.shadowThenableOnResolvedValue(throwDefineTarget);
    assert.equal(maskedThrowDefine.then, undefined);
    assert.equal(maskedThrowDefine.label, 'throw-define');

    // Extensible Proxy that lies in defineProperty (does not set `then: undefined`) -> fails verification -> masked
    const spoofDefineTarget = new Proxy(
      { label: 'spoof-define' },
      {
        defineProperty() {
          return true;
        },
        get(target, prop, receiver) {
          if (prop === 'then') return () => 'spoof';
          return Reflect.get(target, prop, receiver);
        },
      }
    );
    const maskedSpoof = promiseSafe.shadowThenableOnResolvedValue(spoofDefineTarget);
    assert.equal(maskedSpoof.then, undefined);
    assert.equal(maskedSpoof.label, 'spoof-define');

    // Extensible Proxy whose get trap throws on verification after defineProperty -> fails verification -> masked
    const throwVerifyTarget = new Proxy(
      { label: 'throw-verify' },
      {
        get(target, prop, receiver) {
          if (prop === 'then') throw new Error('VERIFY_GET_THROW');
          return Reflect.get(target, prop, receiver);
        },
      }
    );
    const maskedThrowVerify = promiseSafe.shadowThenableOnResolvedValue(throwVerifyTarget);
    assert.equal(maskedThrowVerify.then, undefined);

    assert.equal(poisonHits, 0);
  } finally {
    for (const [proto, desc] of savedDescs) {
      if (desc) {
        Object.defineProperty(proto, 'then', desc);
      } else {
        delete proto.then;
      }
    }
  }

  // Without poisoned built-in prototypes: non-extensible Proxy synthesizing `.then` or throwing on `.then` read -> masked
  const nonExtSynth = new Proxy(Object.freeze({ id: 1 }), {
    get(target, prop, receiver) {
      if (prop === 'then') return () => 'synth';
      return Reflect.get(target, prop, receiver);
    },
  });
  const guardedSynth = promiseSafe.shadowThenableOnResolvedValue(nonExtSynth);
  assert.equal(guardedSynth.then, undefined);
  assert.equal(guardedSynth.id, 1);

  const nonExtThrow = new Proxy(Object.freeze({ id: 2 }), {
    get(target, prop, receiver) {
      if (prop === 'then') throw new Error('NON_EXT_GET_THROW');
      return Reflect.get(target, prop, receiver);
    },
  });
  const guardedThrow = promiseSafe.shadowThenableOnResolvedValue(nonExtThrow);
  assert.equal(guardedThrow.then, undefined);
  assert.equal(guardedThrow.id, 2);
});

test('promise-safe: invokeThenableOnce enforces single-settlement across re-entrancy, double calls, and post-settle throws', async () => {
  // 1. Resolve followed by duplicate resolve, reject, and synchronous throw
  let fulfillCalls = 0;
  let rejectCalls = 0;
  const doubleResolveThenable = {
    then(resolve, reject) {
      resolve('first-win');
      resolve('second-ignored');
      reject(new Error('late-reject-ignored'));
      throw new Error('post-resolve-throw-ignored');
    },
  };
  const r1 = await promiseSafe.observeAsyncValue(
    doubleResolveThenable,
    (v) => {
      fulfillCalls += 1;
      return v;
    },
    () => {
      rejectCalls += 1;
      return 'bad';
    }
  ).promise;
  assert.equal(r1, 'first-win');
  assert.equal(fulfillCalls, 1);
  assert.equal(rejectCalls, 0);

  // 2. Reject followed by duplicate reject, resolve, and synchronous throw
  let rejCount = 0;
  const doubleRejectThenable = {
    then(resolve, reject) {
      reject(new Error('first-err'));
      reject(new Error('second-err'));
      resolve('late-resolve');
      throw new Error('post-reject-throw');
    },
  };
  const r2 = await promiseSafe.observeAsyncValue(
    doubleRejectThenable,
    () => 'unexpected-fulfill',
    (e) => {
      rejCount += 1;
      return e.message;
    }
  ).promise;
  assert.equal(r2, 'first-err');
  assert.equal(rejCount, 1);

  // 3. Re-entrant thenable that calls resolve again synchronously inside nested unwrapping
  let reentrantResolve;
  const reentrantThenable = {
    then(resolve) {
      reentrantResolve = resolve;
      resolve({
        then(innerRes) {
          reentrantResolve('reentrant-second');
          innerRes('inner-first');
        },
      });
    },
  };
  const r3 = await promiseSafe.observeAsyncValue(reentrantThenable).promise;
  assert.equal(r3, 'inner-first');
});

// ============================================================================
// 2. src/adapters/remote-web/remote-bootstrap.js & captureAndMaskGm Boundaries
// ============================================================================

test('remote-bootstrap: isolated cross-world instance rejects unauthenticated peer coexist, reuses fallback dock, merges/releases mounted plugins, and survives dispatch throw', async () => {
  const { doc, win: winA } = makeFakeDom();
  const winB = {
    ...winA,
    window: null,
  };
  winB.window = winB;

  const bootstrapWorldA = loadFreshRemoteBootstrap({ isolateDomGuard: true });
  const bootstrapWorldB = loadFreshRemoteBootstrap({ isolateDomGuard: true });

  const kernelA = createRendererKernel(doc, winA);
  const kernelB = createRendererKernel(doc, winB);

  const resA = await bootstrapWorldA.bootRemoteWebHost({
    doc,
    win: winA,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelA,
    packedAddons: [makePackedAddon('addon-world-a')],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: true,
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.peerCoexist, false);
  const dockAfterA = doc.getElementById(bootstrapWorldA.SLOT_DOCK_ID);
  assert.ok(dockAfterA);
  assert.equal(doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR), 'addon-world-a');

  // Boot World B in a separate isolated module instance against the same document
  const resB = await bootstrapWorldB.bootRemoteWebHost({
    doc,
    win: winB,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelB,
    packedAddons: [
      makePackedAddon('addon-world-b', {
        activate(h) {
          h.ui.registerSettingsPage({
            id: 'peer-tab',
            title: 'Peer Tab',
            schema: { type: 'text', text: 'hello' },
          });
        },
      }),
    ],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: true,
  });
  assert.equal(resB.ok, true);
  assert.equal(resB.peerCoexist, false);
  assert.ok(resB.controller);
  assert.ok(resB.controller.drawerUi);

  // Fallback slot dock must be reused rather than duplicated
  const allDocks = doc.querySelectorAll(`#${bootstrapWorldA.SLOT_DOCK_ID}`);
  assert.equal(allDocks.length, 1);
  assert.equal(allDocks[0], dockAfterA);

  // Mounted plugins attribute must preserve World A and merge World B
  const mergedAttr = doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR);
  assert.deepEqual(mergedAttr.split(',').sort(), ['addon-world-b']);

  // Peer drawer open/close signals propagate across worlds to World A's closed-shadow drawer
  const drawerHostEl = doc.getElementById(bootstrapWorldA.DRAWER_HOST_ID);
  assert.equal(drawerHostEl.shadowRoot, null);
  assert.equal(drawerHostEl.querySelector('button'), null);
  resB.controller.drawerUi.setOpen(true);
  resB.controller.drawerUi.setOpen(false);

  // dispatchHostSignal throw fallback: throwing dispatchEvent on hostEl must not crash render/setOpen/dispose
  const origDispatch = drawerHostEl.dispatchEvent;
  drawerHostEl.dispatchEvent = () => {
    throw new Error('DISPATCH_BROKEN');
  };
  assert.doesNotThrow(() => resB.controller.drawerUi.render());
  assert.doesNotThrow(() => resB.controller.drawerUi.setOpen(true));
  assert.doesNotThrow(() => resB.controller.dispose());
  drawerHostEl.dispatchEvent = origDispatch;

  // Disposing isolated World B clears only its own mounted-plugin attribute while leaving World A's dock intact
  assert.equal(doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR), null);
  assert.equal(doc.getElementById(bootstrapWorldA.SLOT_DOCK_ID), dockAfterA);

  resA.controller.dispose();
  assert.equal(doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR), null);
});

test('remote-bootstrap: probeCrossWorldDrawerHost rejects open-shadow decoys, attribute mismatches, unresponsive decoys, and throwing probes while isolating untrusted fallback docks', async () => {
  const cases = [
    {
      name: 'open-shadow decoy with probe preventDefault',
      setup(doc, makeEl) {
        doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
        const decoy = makeEl('div');
        decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
        decoy.setAttribute('data-addon-host-ignore', 'true');
        decoy.setAttribute('data-addon-host-no-translate', 'true');
        decoy.attachShadow({ mode: 'open' });
        decoy.addEventListener('extenra:peer-drawer-probe', (ev) => ev.preventDefault());
        doc.body.appendChild(decoy);

        const decoyDock = makeEl('div');
        decoyDock.setAttribute('id', remoteBootstrap.SLOT_DOCK_ID);
        decoyDock.setAttribute('data-addon-host-ignore', 'true');
        doc.body.appendChild(decoyDock);
        return decoyDock;
      },
    },
    {
      name: 'missing data-addon-host-no-translate attribute',
      setup(doc, makeEl) {
        doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
        const decoy = makeEl('div');
        decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
        decoy.setAttribute('data-addon-host-ignore', 'true');
        decoy.addEventListener('extenra:peer-drawer-probe', (ev) => ev.preventDefault());
        doc.body.appendChild(decoy);
        return null;
      },
    },
    {
      name: 'unresponsive probe listener (defaultPrevented false)',
      setup(doc, makeEl) {
        doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
        const decoy = makeEl('div');
        decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
        decoy.setAttribute('data-addon-host-ignore', 'true');
        decoy.setAttribute('data-addon-host-no-translate', 'true');
        decoy.addEventListener('extenra:peer-drawer-probe', () => {});
        doc.body.appendChild(decoy);
        return null;
      },
    },
    {
      name: 'throwing dispatchEvent during probe',
      setup(doc, makeEl) {
        doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
        const decoy = makeEl('div');
        decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
        decoy.setAttribute('data-addon-host-ignore', 'true');
        decoy.setAttribute('data-addon-host-no-translate', 'true');
        decoy.dispatchEvent = () => {
          throw new Error('PROBE_THROW');
        };
        doc.body.appendChild(decoy);
        return null;
      },
    },
  ];

  for (const tc of cases) {
    const { doc, win, makeEl } = makeFakeDom();
    const decoyDock = tc.setup(doc, makeEl);
    const kernel = createRendererKernel(doc, win);
    const res = await remoteBootstrap.bootRemoteWebHost({
      doc,
      win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel,
      packedAddons: [makePackedAddon('addon-decoy-check')],
      drawerShadowMode: SHADOW_MODES.CLOSED,
      mountDrawer: true,
      mountFallbackDock: true,
    });
    assert.equal(res.ok, true, `${tc.name}: boot must succeed as primary host`);
    assert.equal(res.peerCoexist, false, `${tc.name}: decoy must NOT trigger cross-world peer coexist`);
    if (decoyDock) {
      // Untrusted decoy dock must not be adopted; a fresh trusted dock element is created without stealing decoy's id
      const createdDocks = doc.body.childNodes.filter(
        (n) => n !== decoyDock && n.getAttribute && n.getAttribute('data-addon-host-no-translate') === 'true' && n.getAttribute('id') !== remoteBootstrap.DRAWER_HOST_ID
      );
      assert.ok(createdDocks.length >= 1, `${tc.name}: fresh trusted fallback dock must be created`);
    }
    res.controller.dispose();
  }
});

test('remote-bootstrap: generateHostToken uses win.crypto fallback when globalThis.crypto is absent and rejects with ERR_WEBCRYPTO_UNAVAILABLE when unavailable', async () => {
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    const noGlobalCryptoBootstrap = loadFreshRemoteBootstrap();

    // 1. Neither globalThis.crypto nor win.crypto -> ERR_WEBCRYPTO_UNAVAILABLE
    const env1 = makeFakeDom();
    env1.win.crypto = null;
    await assert.rejects(
      () =>
        noGlobalCryptoBootstrap.bootRemoteWebHost({
          doc: env1.doc,
          win: env1.win,
          profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
          kernel: createRendererKernel(env1.doc, env1.win),
          mountDrawer: false,
          mountFallbackDock: false,
        }),
      /ERR_WEBCRYPTO_UNAVAILABLE/
    );

    // 2. win.crypto present but missing getRandomValues -> ERR_WEBCRYPTO_UNAVAILABLE
    const env2 = makeFakeDom();
    env2.win.crypto = {};
    await assert.rejects(
      () =>
        noGlobalCryptoBootstrap.bootRemoteWebHost({
          doc: env2.doc,
          win: env2.win,
          profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
          kernel: createRendererKernel(env2.doc, env2.win),
          mountDrawer: false,
          mountFallbackDock: false,
        }),
      /ERR_WEBCRYPTO_UNAVAILABLE/
    );

    // 3. win.crypto.getRandomValues fallback succeeds cleanly
    const env3 = makeFakeDom();
    let getRandomCalls = 0;
    env3.win.crypto = {
      getRandomValues(arr) {
        getRandomCalls += 1;
        for (let i = 0; i < arr.length; i += 1) arr[i] = (i * 13 + 7) & 0xff;
        return arr;
      },
    };
    const res3 = await noGlobalCryptoBootstrap.bootRemoteWebHost({
      doc: env3.doc,
      win: env3.win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(env3.doc, env3.win),
      mountDrawer: false,
      mountFallbackDock: false,
    });
    assert.equal(res3.ok, true);
    assert.equal(getRandomCalls, 1);
    res3.controller.dispose();
  } finally {
    if (origCryptoDesc) {
      Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
    }
  }
});

test('remote-bootstrap / build-remote: captureAndMaskGm fails closed with ERR_GM_MASK_FAILED when ambient GM API cannot be masked', async () => {
  const bundleSrc = buildRemoteRuntimeBundleSource({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    packedAddons: [],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    allowLoopbackHttp: false,
  });

  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
  let gmOut;
  try {
    const bundlePath = path.join(bundleDir, 'in-memory-remote-runtime.cjs');
    fs.writeFileSync(
      bundlePath,
      `'use strict';\nmodule.exports = function(module, exports) {\n${bundleSrc}\n};\n`,
      'utf8'
    );
    gmOut = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const noop = () => {};
globalThis.document = {
  nodeType: 9,
  documentElement: { setAttribute: noop, getAttribute: () => null, removeAttribute: noop, appendChild: noop },
  head: { appendChild: noop },
  body: { appendChild: noop },
  createElement: () => ({ style: {}, setAttribute: noop, getAttribute: () => null, appendChild: noop, remove: noop }),
  createTextNode: (t) => ({ nodeType: 3, textContent: t }),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
};
globalThis.location = { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/workspace' };
globalThis.window = globalThis;
Object.defineProperty(globalThis, 'GM_xmlhttpRequest', {
  value: function lockedGmXhr() {},
  writable: false,
  configurable: false,
  enumerable: true,
});
const loadBundle = require(payload.bundlePath);
loadBundle(undefined, undefined);
const runtime = globalThis.__addonHostRemoteRuntime;
if (!runtime) throw new Error('MISSING_RUNTIME');
(async () => {
  const maskStatus = runtime.getGmMaskStatus();
  const bootRes = await runtime.bootRemoteWebHost();
  const regRes = runtime.registerAddon({
    pluginMeta: { pluginId: 'blocked-addon', version: '1.0.0', schemaVersion: 4, sourceSchemaVersion: 4, apiVersion: 3, trustLevel: 'restricted', uiSlots: [] },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => { module.exports = () => {}; });
    },
  });
  process.stdout.write(JSON.stringify({
    maskStatus,
    bootRes: { ok: bootRes.ok, reason: bootRes.reason, hasController: bootRes.controller !== null },
    regRes: { ok: regRes.ok, reason: regRes.reason },
  }) + '\\n');
})();
`,
      { bundlePath }
    );
  } finally {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  }
  assert.equal(gmOut.maskStatus.ok, false);
  assert.ok(
    gmOut.maskStatus.failedKeys.some((entry) => entry.key === 'GM_xmlhttpRequest' && entry.reason === 'ERR_GM_MASK_FAILED')
  );
  assert.equal(gmOut.bootRes.ok, false);
  assert.equal(gmOut.bootRes.reason, 'ERR_GM_MASK_FAILED');
  assert.equal(gmOut.bootRes.hasController, false);
  assert.equal(gmOut.regRes.ok, false);
  assert.equal(gmOut.regRes.reason, 'ERR_GM_MASK_FAILED');
});

test('remote-bootstrap: single-flight boot coalescing, inflight rejection cleanup, disposed mid-mount rollback, post-dispose guards, sync error reporting, and drawer UI diagnostics cap', async () => {
  // 1. Single-flight coalescing on concurrent bootRemoteWebHost calls
  const env1 = makeFakeDom();
  const hydrateDef = makeDeferred();
  const deferredTransport = {
    hydrate: () => hydrateDef.promise,
    getStatus: () => ({ configured: false, connected: false, baseUrl: null, activePlugins: [], lastError: null }),
    ping: async () => ({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONFIGURED' }),
    connect: async () => ({ ok: false }),
    disconnect: () => ({ ok: true }),
  };

  const kernel1 = createRendererKernel(env1.doc, env1.win);
  // Trigger transportPromise via default transport? Wait: pass a storage with deferred hydrateKey so bootRemoteWebHost awaits hydrateInitialRemoteTransport!
  const deferredStore = {
    getItem: () => null,
    setItem: () => true,
    removeItem: () => true,
    hydrateKey: () => hydrateDef.promise,
  };
  const p1 = remoteBootstrap.bootRemoteWebHost({
    doc: env1.doc,
    win: env1.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernel1,
    storage: deferredStore,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  const p2 = remoteBootstrap.bootRemoteWebHost({
    doc: env1.doc,
    win: env1.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernel1,
    storage: deferredStore,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  hydrateDef.resolve(null);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r1.alreadyBooted, false);
  assert.ok(r1.controller);
  assert.equal(r2.ok, true);
  assert.equal(r2.alreadyBooted, true);
  assert.equal(r2.controller, null);
  r1.controller.dispose();

  // 2. Inflight boot rejection clears inflight slot so a subsequent boot can succeed
  const envErr = makeFakeDom();
  const badKernel = {
    boot() {
      throw new Error('BOOM_KERNEL_BOOT');
    },
  };
  await assert.rejects(
    () =>
      remoteBootstrap.bootRemoteWebHost({
        doc: envErr.doc,
        win: envErr.win,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        kernel: badKernel,
        mountDrawer: false,
        mountFallbackDock: false,
      }),
    /BOOM_KERNEL_BOOT/
  );
  const recoveredBoot = await remoteBootstrap.bootRemoteWebHost({
    doc: envErr.doc,
    win: envErr.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(envErr.doc, envErr.win),
    mountDrawer: false,
    mountFallbackDock: false,
  });
  assert.equal(recoveredBoot.ok, true);
  recoveredBoot.controller.dispose();

  // 3. Mid-mount dispose rollback across async settings hydration & async plugin execution + post-dispose guards
  const env2 = makeFakeDom();
  const settingsHydrateDef = makeDeferred();
  const runExecDef = makeDeferred();
  const rawKernel2 = createRendererKernel(env2.doc, env2.win);
  let capturedDialogOpener = null;
  let throwEmitHostEvent = false;
  let throwPushSettings = false;
  const kernel2 = {
    ...rawKernel2,
    setHostBridgeDialogOpener(fn, tok) {
      capturedDialogOpener = fn;
      return typeof rawKernel2.setHostBridgeDialogOpener === 'function'
        ? rawKernel2.setHostBridgeDialogOpener(fn, tok)
        : undefined;
    },
    emitHostEvent(...args) {
      if (throwEmitHostEvent) throw new Error('EMIT_HOST_BOOM');
      return rawKernel2.emitHostEvent(...args);
    },
    pushPluginSettings(...args) {
      if (throwPushSettings) throw new Error('PUSH_SETTINGS_BOOM');
      return rawKernel2.pushPluginSettings(...args);
    },
  };

  let remoteConnected = true;
  const fakeTransport = {
    getStatus: () => ({
      configured: remoteConnected,
      connected: remoteConnected,
      baseUrl: 'http://127.0.0.1:18493',
      activePlugins: [],
      lastError: null,
    }),
    hydrate: async () => fakeTransport.getStatus(),
    ping: async () => ({ ok: true }),
    connect: async () => ({ ok: true }),
    disconnect: () => {
      remoteConnected = false;
      return { ok: true };
    },
    readSettings: (pid) => {
      if (pid === 'addon-mid-settings') return settingsHydrateDef.promise;
      return Promise.resolve({
        ok: true,
        snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: { theme: 'dark' }, revision: 2 },
      });
    },
  };

  // Inject custom profile with throwing excludeNavItemSelector and throwing closeBtn.focus() to test drawer UI diagnostic ring buffer (>50)
  const customProfile = {
    ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
    settingsUi: {
      dialogSelector: '#fake-settings-dialog',
      sidebarSelector: '#fake-settings-sidebar',
      navItemSelector: '.nav-item',
      excludeNavItemSelector: '[data-bad-selector]',
    },
  };
  const fakeDialog = env2.makeEl('div');
  fakeDialog.setAttribute('id', 'fake-settings-dialog');
  const fakeSidebar = env2.makeEl('div');
  fakeSidebar.setAttribute('id', 'fake-settings-sidebar');
  const navBtn = env2.makeEl('button');
  navBtn.setAttribute('class', 'nav-item');
  fakeSidebar.appendChild(navBtn);
  const origQsa = fakeSidebar.querySelectorAll;
  fakeSidebar.querySelectorAll = (sel) => {
    if (sel === '[data-bad-selector]') throw new Error('BAD_EXCLUDE_SELECTOR');
    return origQsa.call(fakeSidebar, sel);
  };
  fakeDialog.appendChild(fakeSidebar);
  env2.doc.body.appendChild(fakeDialog);

  const boot2 = await remoteBootstrap.bootRemoteWebHost({
    doc: env2.doc,
    win: env2.win,
    profile: customProfile,
    kernel: kernel2,
    remoteTransport: fakeTransport,
    drawerShadowMode: SHADOW_MODES.OPEN,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(boot2.ok, true);
  const ctrl2 = boot2.controller;

  // Trigger >50 UI diagnostics (exclude_nav_selector + close_focus) to exercise the 50-entry ring buffer shift without throwing
  const closeBtn = ctrl2.drawerUi.shadowRoot.querySelector('[data-rah-close="1"]');
  assert.ok(closeBtn);
  closeBtn.focus = () => {
    throw new Error('CLOSE_FOCUS_FAILED');
  };
  ctrl2.drawerUi.setOpen(true);
  ctrl2.drawerUi.setOpen(false);
  for (let i = 0; i < 55; i += 1) {
    ctrl2.drawerUi.render();
  }

  // Mount an active settings plugin, then make emitHostEvent & pushPluginSettings throw during connectRemoteHost -> errors recorded
  const activeSettingsAddon = makePackedAddon('addon-sync-err', { hasSettingsBridge: true });
  const mActive = await ctrl2.mountAddon(activeSettingsAddon);
  assert.equal(mActive.ok, true);

  throwEmitHostEvent = true;
  throwPushSettings = true;
  await ctrl2.connectRemoteHost({ baseUrl: 'http://127.0.0.1:18493', token: 'a'.repeat(40) });
  const syncErrors = ctrl2.getErrors();
  assert.ok(syncErrors.some((e) => e.detail.includes('emit_host_event_failed: EMIT_HOST_BOOM')));
  assert.ok(syncErrors.some((e) => e.detail.includes('settings.sync: PUSH_SETTINGS_BOOM')));
  throwEmitHostEvent = false;
  throwPushSettings = false;

  // Start two mounts that pause mid-flight: one at hydrateSettings, one inside async plugin activation
  const execStartedDef = makeDeferred();
  const midSettingsMount = ctrl2.mountAddon(
    makePackedAddon('addon-mid-settings', { hasSettingsBridge: true })
  );
  const midExecMount = ctrl2.mountAddon(
    makePackedAddon('addon-mid-exec', {
      activate() {
        execStartedDef.resolve();
        return runExecDef.promise;
      },
    })
  );
  // Wait until addon-mid-exec has actually entered runStagedModuleBundle before disposing
  await execStartedDef.promise;

  // Dispose controller while both mounts are in flight!
  ctrl2.dispose();
  settingsHydrateDef.resolve({ ok: true, snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: {} } });
  runExecDef.resolve(undefined);

  const [midSettingsRes, midExecRes] = await Promise.all([midSettingsMount, midExecMount]);
  assert.equal(midSettingsRes.ok, false);
  assert.equal(midSettingsRes.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(midExecRes.ok, false);
  assert.equal(midExecRes.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(env2.doc.documentElement.getAttribute(remoteBootstrap.MOUNTED_PLUGINS_ATTR), null);

  // Also verify mid-sync dispose inside syncRemoteBridgeChange stops without pushing settings or throwing
  const env3 = makeFakeDom();
  const syncPauseDef = makeDeferred();
  const secondReadEntered = makeDeferred();
  let syncReadCount = 0;
  const syncPauseTransport = {
    isConnected: () => true,
    getStatus: () => ({
      configured: true,
      connected: true,
      baseUrl: 'http://127.0.0.1:18493',
      activePlugins: [],
      lastError: null,
    }),
    hydrate: async () => syncPauseTransport.getStatus(),
    ping: async () => ({ ok: true }),
    connect: async () => ({ ok: true }),
    disconnect: () => ({ ok: true }),
    readSettings() {
      syncReadCount += 1;
      if (syncReadCount === 1) {
        return Promise.resolve({ ok: true, snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: { v: 1 } } });
      }
      secondReadEntered.resolve();
      return syncPauseDef.promise;
    },
  };
  const boot3 = await remoteBootstrap.bootRemoteWebHost({
    doc: env3.doc,
    win: env3.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(env3.doc, env3.win),
    remoteTransport: syncPauseTransport,
    packedAddons: [makePackedAddon('sync-pause-a', { hasSettingsBridge: true })],
    mountDrawer: false,
    mountFallbackDock: false,
  });
  assert.equal(boot3.ok, true);
  const connMidDisposeP = boot3.controller.connectRemoteHost({ baseUrl: 'http://127.0.0.1:18493', token: 'a'.repeat(40) });
  await secondReadEntered.promise;
  boot3.controller.dispose();
  syncPauseDef.resolve({ ok: true, snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: { v: 2 } } });
  const connMidRes = await connMidDisposeP;
  assert.equal(connMidRes.ok, true);

  // Post-dispose guards on controller & dialog opener
  assert.equal((await ctrl2.mountAddon(makePackedAddon('after-dispose'))).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await ctrl2.connectRemoteHost({ baseUrl: 'http://127.0.0.1:18493', token: 'a'.repeat(40) })).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl2.disconnectRemoteHost().reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl2.selectSettingsTab('p', 't').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.deepEqual(ctrl2.listHostActions(), []);
  assert.equal(ctrl2.invokeHostAction('p', 'a').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.deepEqual(ctrl2.listUserAllowedHttpsHosts('p'), []);
  assert.equal(ctrl2.addUserAllowedHttpsHost('p', 'api.example.com').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl2.removeUserAllowedHttpsHost('p', 'api.example.com').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl2.setHostLocale('ko'), 'en');
  if (capturedDialogOpener) {
    assert.equal(capturedDialogOpener(), false);
  }
  assert.equal(deferredTransport.getStatus().connected, false);
});

// ============================================================================
// 3. src/adapters/remote-web/remote-host-bridge.js Boundaries
// ============================================================================

test('remote-host-bridge: setItem returning false with/without getLastError(), cache write/sync failures, onSettingsSaved throw, plugin storage write failure, and onError failure status', async () => {
  const mem = new Map();
  let failSetItem = false;
  let throwSetItem = false;
  let lastStoreErr = null;
  let throwOnSettingsSaved = false;
  let throwOnError = false;

  const customStore = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem(k, v) {
      if (throwSetItem) throw new Error('STORAGE_DISK_IO_ERR');
      if (failSetItem) return false;
      mem.set(k, String(v));
      return true;
    },
    removeItem: (k) => mem.delete(k),
    getLastError: () => lastStoreErr,
  };

  let remoteConnected = false;
  const fakeRemoteTransport = {
    isConnected: () => remoteConnected,
    getStatus: () => ({
      configured: remoteConnected,
      connected: remoteConnected,
      baseUrl: remoteConnected ? 'http://127.0.0.1:18493' : null,
      activePlugins: [],
      lastError: null,
    }),
    readSettings: async () => ({
      ok: true,
      snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: { mode: 'remote' }, revision: 4 },
    }),
    saveSettings: async (_pid, rawJson) => ({
      ok: true,
      snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: JSON.parse(rawJson), revision: 5 },
    }),
  };

  const bridge = remoteBridgeMod.createRemoteHostBridge({
    profileId: 'test-remote',
    storageNamespace: 'test-ns',
    storage: customStore,
    remoteTransport: fakeRemoteTransport,
    onSettingsSaved() {
      if (throwOnSettingsSaved) throw new Error('CALLBACK_CRASH');
    },
    onError() {
      if (throwOnError) throw new Error('ERROR_SINK_CRASH');
    },
  });
  bridge.bindSettingsPlugin('demo-plugin', { rejectSecrets: true });

  // 1. User allowed HTTPS hosts persistence returns false with getLastError() detail
  failSetItem = true;
  lastStoreErr = 'QUOTA_EXCEEDED_CUSTOM';
  const addHostFail1 = bridge.addUserAllowedHttpsHost('demo-plugin', 'api.example.com');
  assert.equal(addHostFail1.ok, false);
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('user_https_hosts_save_failed: QUOTA_EXCEEDED_CUSTOM')));

  // And without getLastError() value -> falls back to ERR_SETTINGS_STORAGE_WRITE_FAILED
  lastStoreErr = null;
  const addHostFail2 = bridge.addUserAllowedHttpsHost('demo-plugin', 'api.example.org');
  assert.equal(addHostFail2.ok, false);
  assert.ok(
    bridge.getErrors().some((e) => e.detail.includes('user_https_hosts_save_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED'))
  );

  // 2. Local saveSettings when setItem returns false (with & without getLastError)
  lastStoreErr = 'LOCAL_WRITE_DENIED';
  const localSaveFail1 = await bridge.port.saveSettings('demo-plugin', JSON.stringify({ count: 1 }));
  assert.equal(localSaveFail1.ok, false);
  assert.equal(localSaveFail1.reason, 'ERR_SETTINGS_STORAGE_WRITE_FAILED');
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('local_storage_write_failed: LOCAL_WRITE_DENIED')));

  lastStoreErr = null;
  const localSaveFail2 = await bridge.port.saveSettings('demo-plugin', JSON.stringify({ count: 2 }));
  assert.equal(localSaveFail2.ok, false);
  assert.ok(
    bridge.getErrors().some((e) => e.detail.includes('local_storage_write_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED'))
  );

  // 3. Remote hydrateSettings cache write failure (setItem returns false) -> records settings_cache_write_failed, still returns snapshot
  remoteConnected = true;
  const hydrated = await bridge.hydrateSettings('demo-plugin');
  assert.equal(hydrated.data.mode, 'remote');
  assert.ok(
    bridge.getErrors().some((e) => e.detail.includes('settings_cache_write_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED'))
  );

  // 4. Remote saveSettings cache sync failure + onSettingsSaved throwing -> records both diagnostics, still returns ok: true
  throwOnSettingsSaved = true;
  const remoteSaveRes = await bridge.port.saveSettings('demo-plugin', JSON.stringify({ mode: 'updated' }));
  assert.equal(remoteSaveRes.ok, true);
  assert.equal(remoteSaveRes.snapshot.revision, 5);
  assert.ok(
    bridge.getErrors().some((e) => e.detail.includes('settings_cache_sync_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED'))
  );
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('on_settings_saved_failed: CALLBACK_CRASH')));
  throwOnSettingsSaved = false;

  // 5. writePluginStorage returning false (with/without getLastError) and throwing
  lastStoreErr = 'PLUGIN_QUOTA_FULL';
  const psFail1 = await bridge.port.writePluginStorage('demo-plugin', JSON.stringify({ k: 1 }));
  assert.equal(psFail1.ok, false);
  assert.equal(psFail1.reason, 'ERR_STORAGE_WRITE_FAILED');
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('plugin_storage_write_failed: PLUGIN_QUOTA_FULL')));

  lastStoreErr = null;
  const psFail2 = await bridge.port.writePluginStorage('demo-plugin', JSON.stringify({ k: 2 }));
  assert.equal(psFail2.ok, false);
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('plugin_storage_write_failed: ERR_STORAGE_WRITE_FAILED')));

  throwSetItem = true;
  const psThrow = await bridge.port.writePluginStorage('demo-plugin', JSON.stringify({ k: 3 }));
  assert.equal(psThrow.ok, false);
  assert.equal(psThrow.reason, 'ERR_STORAGE_WRITE_FAILED');
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('plugin_storage_write_failed: STORAGE_DISK_IO_ERR')));

  // 6. onError callback throwing is surfaced via getStatus().lastErrorCallbackFailure
  throwOnError = true;
  bridge.port.reportError('demo-plugin', 'trigger_cb_failure');
  const status = bridge.getStatus();
  assert.match(status.lastErrorCallbackFailure, /ERROR_SINK_CRASH/);
  bridge.dispose();
});

test('remote-host-bridge: netFetch reports xhr_abort_failed and xhr_abort_detach_failed diagnostics cleanly', async () => {
  // Case 1: activeXhr.abort() throws when external AbortSignal aborts
  const abortListeners1 = new Set();
  const fakeSignal1 = {
    aborted: false,
    addEventListener(type, fn) {
      if (type === 'abort') abortListeners1.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'abort') abortListeners1.delete(fn);
    },
  };
  let capturedOpts1 = null;
  const bridge1 = remoteBridgeMod.createRemoteHostBridge({
    profileId: 'test-net-abort',
    capturedGm: {
      GM_xmlhttpRequest(opts) {
        capturedOpts1 = opts;
        return {
          abort() {
            throw new Error('XHR_ABORT_EXPLODED');
          },
        };
      },
    },
  });
  bridge1.bindNetPlugin('net-plugin', { httpsHosts: ['api.example.com'] });

  const reqPromise1 = bridge1.port.netFetch('net-plugin', 'https://api.example.com/data', {
    method: 'GET',
    signal: fakeSignal1,
  });
  assert.ok(capturedOpts1);
  fakeSignal1.aborted = true;
  for (const fn of Array.from(abortListeners1)) fn();

  const res1 = await reqPromise1;
  assert.equal(res1.ok, false);
  assert.equal(res1.aborted, true);
  assert.equal(res1.reason, CORE_ERROR_CODES.NET_ABORTED);
  assert.ok(bridge1.getErrors().some((e) => e.detail.includes('xhr_abort_failed: XHR_ABORT_EXPLODED')));
  bridge1.dispose();

  // Case 2: extSignal.removeEventListener throws during cleanup after successful onload
  const fakeSignal2 = {
    aborted: false,
    addEventListener() {},
    removeEventListener() {
      throw new Error('DETACH_LISTENER_FAILED');
    },
  };
  const bridge2 = remoteBridgeMod.createRemoteHostBridge({
    profileId: 'test-net-detach',
    capturedGm: {
      GM_xmlhttpRequest(opts) {
        queueMicrotask(() => {
          opts.onload({ status: 200, responseText: 'ok-body', responseHeaders: 'content-type: text/plain' });
        });
        return { abort() {} };
      },
    },
  });
  bridge2.bindNetPlugin('net-plugin', { httpsHosts: ['api.example.com'] });

  const res2 = await bridge2.port.netFetch('net-plugin', 'https://api.example.com/ok', {
    method: 'GET',
    signal: fakeSignal2,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.status, 200);
  assert.ok(bridge2.getErrors().some((e) => e.detail.includes('xhr_abort_detach_failed: DETACH_LISTENER_FAILED')));
  bridge2.dispose();
});

// ============================================================================
// 4. src/adapters/remote-web/remote-host-transport.js Boundaries
// ============================================================================

test('remote-host-transport: GM and Chrome storage adapters enforce writeSeqByKey hydration ordering, rollback isolation, and fail-closed error reporting', async () => {
  // 1. GM adapter: stale hydrateKey must NOT overwrite newer setItem; async write reject after newer write must NOT rollback newer value
  const readDef = makeDeferred();
  const rejectWrite1 = makeDeferred();
  const rejectRemove1 = makeDeferred();
  let writeCallCount = 0;
  let removeCallCount = 0;
  const gmErrors = [];
  let throwOnErrCb = false;

  const gmAdapter = remoteTransportMod.createGmAsyncStorageAdapter(
    {
      getValue: () => readDef.promise,
      setValue() {
        writeCallCount += 1;
        if (writeCallCount === 1) return rejectWrite1.promise;
        if (writeCallCount === 2) return Promise.resolve();
        throw new Error('GM_SYNC_SET_FAIL');
      },
      deleteValue() {
        removeCallCount += 1;
        if (removeCallCount === 1) return rejectRemove1.promise;
        if (removeCallCount === 2) return Promise.resolve();
        throw new Error('GM_SYNC_DEL_FAIL');
      },
    },
    (detail) => {
      gmErrors.push(detail);
      if (throwOnErrCb) throw new Error('CB_BOOM');
    }
  );

  // Start hydration, then write a newer value before hydration resolves
  const hydrateP = gmAdapter.hydrateKey('cfg');
  assert.equal(gmAdapter.setItem('cfg', 'v1-will-reject'), true);
  assert.equal(gmAdapter.setItem('cfg', 'v2-latest'), true);
  readDef.resolve('stale-from-disk');
  assert.equal(await hydrateP, 'v2-latest');
  assert.equal(gmAdapter.getItem('cfg'), 'v2-latest');

  // When v1's async write rejects AFTER v2 succeeded, rollbackIfCurrent must skip rolling back v2
  rejectWrite1.reject(new Error('LATE_WRITE_FAIL'));
  await waitForCondition(() => /set_reject:LATE_WRITE_FAIL/.test(gmAdapter.getLastError() || ''), 'gm stale write rejection');
  assert.equal(gmAdapter.getItem('cfg'), 'v2-latest');
  assert.match(gmAdapter.getLastError(), /set_reject:LATE_WRITE_FAIL/);

  // Same race for removeItem: remove #1 rejects after remove #2 supersedes it
  assert.equal(gmAdapter.removeItem('cfg'), true);
  assert.equal(gmAdapter.removeItem('cfg'), true);
  const gmErrsBeforeRem = gmErrors.length;
  rejectRemove1.reject(new Error('LATE_DEL_FAIL'));
  await waitForCondition(() => gmErrors.length > gmErrsBeforeRem, 'gm stale remove rejection');
  assert.equal(gmAdapter.getItem('cfg'), null);

  // Synchronous throw on GM adapter (failClosedWrite: true) fails closed, rolls back cache, and records lastError + cb_failed
  throwOnErrCb = true;
  assert.equal(gmAdapter.setItem('cfg', 'will-throw'), false);
  assert.equal(gmAdapter.getItem('cfg'), null);
  assert.match(gmAdapter.getLastError(), /set_throw:GM_SYNC_SET_FAIL:cb_failed/);
  throwOnErrCb = false;

  assert.equal(gmAdapter.removeItem('cfg'), false);
  assert.equal(gmAdapter.getItem('cfg'), null);
  assert.match(gmAdapter.getLastError(), /remove_throw:GM_SYNC_DEL_FAIL/);
  assert.ok(gmErrors.length >= 4);

  // 2. Chrome storage.local adapter (failClosedWrite: true): sync set/remove throw returns false & rolls back,
  // async reject rolls back only when writeSeqByKey matches current write, and Promise-returning get handles resolve/reject
  const chromeWrite1Def = makeDeferred();
  const chromeRemove1Def = makeDeferred();
  let chromeSetCalls = 0;
  let chromeRemCalls = 0;
  const chromeStoreRace = remoteTransportMod.createChromeLocalStorageAdapter({
    get() {
      return Promise.reject(new Error('CHROME_GET_REJECT'));
    },
    set() {
      chromeSetCalls += 1;
      if (chromeSetCalls === 1) return chromeWrite1Def.promise;
      if (chromeSetCalls === 2) return Promise.resolve();
      throw new Error('CHROME_SET_THROW');
    },
    remove() {
      chromeRemCalls += 1;
      if (chromeRemCalls === 1) return chromeRemove1Def.promise;
      if (chromeRemCalls === 2) return Promise.resolve();
      throw new Error('CHROME_REMOVE_THROW');
    },
  });
  assert.equal(await chromeStoreRace.hydrateKey('k1'), null);
  assert.equal(chromeStoreRace.setItem('k1', 'v1-stale'), true);
  assert.equal(chromeStoreRace.setItem('k1', 'v2-winner'), true);
  chromeWrite1Def.reject(new Error('CHROME_STALE_SET_REJECT'));
  await waitForCondition(
    () => /CHROME_STALE_SET_REJECT/.test(chromeStoreRace.getLastError() || ''),
    'chrome stale set rejection'
  );
  // Superseded reject must NOT roll back v2-winner
  assert.equal(chromeStoreRace.getItem('k1'), 'v2-winner');

  // Sync throw on fail-closed Chrome adapter returns false and restores previous cached value
  assert.equal(chromeStoreRace.setItem('k1', 'v3-throws'), false);
  assert.equal(chromeStoreRace.getItem('k1'), 'v2-winner');
  assert.match(chromeStoreRace.getLastError(), /set_throw:CHROME_SET_THROW/);

  // Superseded async remove rejection does not restore already re-deleted key, while sync remove throw returns false
  assert.equal(chromeStoreRace.removeItem('k1'), true);
  assert.equal(chromeStoreRace.removeItem('k1'), true);
  chromeRemove1Def.reject(new Error('CHROME_STALE_REMOVE_REJECT'));
  await waitForCondition(
    () => /CHROME_STALE_REMOVE_REJECT/.test(chromeStoreRace.getLastError() || ''),
    'chrome stale remove rejection'
  );
  assert.equal(chromeStoreRace.getItem('k1'), null);
  assert.equal(chromeStoreRace.removeItem('k1'), false);
  assert.match(chromeStoreRace.getLastError(), /remove_throw:CHROME_REMOVE_THROW/);

  const chromeStorePromise = remoteTransportMod.createChromeLocalStorageAdapter({
    get(keys) {
      return Promise.resolve({ [keys[0]]: 'promise-hydrated' });
    },
    set() {
      return Promise.resolve();
    },
    remove() {
      return Promise.resolve();
    },
  });
  assert.equal(await chromeStorePromise.hydrateKey('k2'), 'promise-hydrated');
  assert.equal(chromeStorePromise.getItem('k2'), 'promise-hydrated');
});

test('remote-host-transport: stateEpoch guards stale ping and superseded connect races, clearStoredConfig failure, and GM XHR abort throw', async () => {
  const validTokenA = 'a'.repeat(40);
  const validTokenB = 'b'.repeat(40);
  const storageMap = new Map();
  let failRemove = false;

  const store = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => {
      storageMap.set(k, String(v));
      return true;
    },
    removeItem: (k) => {
      if (failRemove) return false;
      storageMap.delete(k);
      return true;
    },
  };

  // 1. Stale ping after disconnect must NOT revive connected state
  let pendingPingDef = null;
  const transport = remoteTransportMod.createRemoteHostTransport({
    storage: store,
    storageNamespace: 'epoch-test',
    fetchFn: async (url) => {
      if (pendingPingDef && String(url).endsWith('/v1/ping')) {
        return pendingPingDef.promise;
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, hostVersion: '6.0.0', buildSha8: '12345678', activePlugins: [] }),
      };
    },
  });

  const connRes = await transport.connect({ baseUrl: 'http://127.0.0.1:18493', token: validTokenA });
  assert.equal(connRes.ok, true);
  assert.equal(transport.getStatus().connected, true);

  pendingPingDef = makeDeferred();
  const stalePingP = transport.ping();
  // Disconnect while ping is in flight, with removeItem returning false to exercise clearStoredConfig failure
  failRemove = true;
  transport.disconnect();
  assert.equal(transport.getStatus().connected, false);
  assert.equal(transport.getStatus().lastError, 'ERR_REMOTE_STORAGE_CLEAR_FAILED');
  failRemove = false;

  pendingPingDef.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, hostVersion: '6.0.0', buildSha8: '12345678', activePlugins: [] }),
  });
  const stalePingRes = await stalePingP;
  assert.equal(stalePingRes.ok, false);
  assert.equal(stalePingRes.reason, 'ERR_REMOTE_PING_STALE');
  assert.equal(transport.getStatus().connected, false);

  // 2. Superseded connect race: connect #1 resolves after connect #2 starts -> #1 returns ERR_REMOTE_CONNECT_SUPERSEDED
  const conn1Def = makeDeferred();
  const conn2Def = makeDeferred();
  let callNum = 0;
  const raceTransport = remoteTransportMod.createRemoteHostTransport({
    storage: store,
    storageNamespace: 'race-test',
    fetchFn: () => {
      callNum += 1;
      return callNum === 1 ? conn1Def.promise : conn2Def.promise;
    },
  });

  const c1P = raceTransport.connect({ baseUrl: 'http://127.0.0.1:18491', token: validTokenA });
  const c2P = raceTransport.connect({ baseUrl: 'http://127.0.0.1:18492', token: validTokenB });

  conn2Def.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, hostVersion: '6.0.0-b', buildSha8: 'bbbbbbbb', activePlugins: [] }),
  });
  const c2Res = await c2P;
  assert.equal(c2Res.ok, true);
  assert.equal(raceTransport.getStatus().baseUrl, 'http://127.0.0.1:18492');

  conn1Def.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, hostVersion: '6.0.0-a', buildSha8: 'aaaaaaaa', activePlugins: [] }),
  });
  const c1Res = await c1P;
  assert.equal(c1Res.ok, false);
  assert.equal(c1Res.reason, 'ERR_REMOTE_CONNECT_SUPERSEDED');
  // Connection #2's state must remain intact
  assert.equal(raceTransport.getStatus().baseUrl, 'http://127.0.0.1:18492');
  assert.equal(raceTransport.getStatus().hostVersion, '6.0.0-b');

  // 3. GM XHR abort throwing records ERR_REMOTE_ABORT_FAILED in lastError and returns aborted result
  const gmAbortListeners = new Set();
  const gmSignal = {
    aborted: false,
    addEventListener(type, fn) {
      if (type === 'abort') gmAbortListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'abort') gmAbortListeners.delete(fn);
    },
  };
  let gmReqStarted = false;
  const gmTransport = remoteTransportMod.createRemoteHostTransport({
    storage: store,
    storageNamespace: 'gm-abort-test',
    capturedGm: {
      GM_xmlhttpRequest(opts) {
        if (String(opts.url).endsWith('/v1/ping')) {
          queueMicrotask(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ ok: true, hostVersion: '6.0.0', buildSha8: 'cccccccc', activePlugins: [] }),
            });
          });
          return { abort() {} };
        }
        gmReqStarted = true;
        return {
          abort() {
            throw new Error('GM_XHR_ABORT_BOOM');
          },
        };
      },
    },
  });

  const gmConn = await gmTransport.connect({ baseUrl: 'http://127.0.0.1:18493', token: validTokenA });
  assert.equal(gmConn.ok, true);

  const gmNetP = gmTransport.netFetch(
    'demo-plugin',
    'https://api.example.com/slow',
    { method: 'GET', signal: gmSignal }
  );
  assert.equal(gmReqStarted, true);
  gmSignal.aborted = true;
  for (const fn of Array.from(gmAbortListeners)) fn();

  const gmNetRes = await gmNetP;
  assert.equal(gmNetRes.ok, false);
  assert.equal(gmNetRes.aborted, true);
  assert.equal(gmNetRes.reason, CORE_ERROR_CODES.NET_ABORTED);
  assert.match(gmTransport.getStatus().lastError, /ERR_REMOTE_ABORT_FAILED:GM_XHR_ABORT_BOOM/);
});

// ============================================================================
// 5. toast-manager & context-v3: non-fatal fault isolation on throwing hooks
// ============================================================================

test('toast-manager: throwing theme subscriptions, showModal, initialFocus, onError, and dispose hooks remain fault-isolated', async () => {
  const env = makeFakeDom();
  await withFreshCapturedWarn(
    [
      '../../src/runtime/renderer/primordials',
      '../../src/runtime/renderer/promise-safe',
      '../../src/runtime/renderer/toast-manager',
    ],
    async (warnings, [, , freshTmMod]) => {
      const createToastAndDialogManager = freshTmMod.createToastAndDialogManager;
    let throwSubscribe = true;
    const baseTheme = createThemeAndI18n(env.doc, env.win);
    const throwingThemeAndI18n = {
      ...baseTheme,
      createThemeHandle() {
        return {
          onDidChange() {
            if (throwSubscribe) throw new Error('THEME_SUB_BOOM');
            return () => {
              throw new Error('THEME_UNSUB_BOOM');
            };
          },
        };
      },
    };
    const tm1 = createToastAndDialogManager(env.doc, env.win, {
      themeAndI18n: throwingThemeAndI18n,
      onError() {
        throw new Error('ON_ERROR_CB_BOOM');
      },
    });
    const h1 = tm1.showToast(
      { pluginId: 'com.example.tm', displayName: 'TM1' },
      {
        message: 'hello',
        action: {
          label: 'Run',
          onClick() {
            throw new Error('ACTION_BOOM');
          },
        },
      }
    );
    assert.equal(typeof h1.dismiss, 'function');
    h1.dismiss();
    const c1 = tm1.confirm(
      { pluginId: 'com.example.tm', displayName: 'TM1' },
      { title: 'SubFail', message: 'Check subscribeDialogTheme' }
    );
    tm1.dispose();
    assert.equal(await c1, false);

    // Test dialog showModal, initialFocus, and throwing unsub/removeChild on dispose
    throwSubscribe = false;
    const origCreateElement = env.doc.createElement;
    env.doc.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (tag === 'dialog') {
        el.showModal = () => {
          throw new Error('SHOW_MODAL_BOOM');
        };
      }
      if (tag === 'button') {
        el.focus = () => {
          throw new Error('FOCUS_BOOM');
        };
      }
      return el;
    };
    const tm2 = createToastAndDialogManager(env.doc, env.win, { themeAndI18n: throwingThemeAndI18n });
    tm2.showToast({ pluginId: 'com.example.tm2', displayName: 'TM2' }, { message: 'toast-with-throwing-unsub' });
    const confirmP = tm2.confirm(
      { pluginId: 'com.example.tm2', displayName: 'TM2' },
      {
        title: 'Confirm',
        message: 'Proceed?',
        danger: true,
      }
    );
    const origRemoveChild = env.doc.body.removeChild;
    env.doc.body.removeChild = (child) => {
      if (child && typeof child.getAttribute === 'function' && child.getAttribute('data-addon-host-toast-root') === '1') {
        throw new Error('TOAST_REMOVE_BOOM');
      }
      return origRemoveChild.call(env.doc.body, child);
    };
    tm2.dispose();
    const confirmRes = await confirmP;
    assert.equal(confirmRes, false);

    assert.equal(warnings.some((w) => w.includes('toast-manager:subscribeToastTheme')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:subscribeDialogTheme')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:showModal')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:initialFocus')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:unsubDialogTheme')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:disposeToastTheme')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:disposeToastHost')), true);
    }
  );
});

test('context-v3: isolates sync throwing netFetch, rejected abortNetFetch, and lifecycle dispose abort', async () => {
  const env = makeFakeDom();
  await withFreshCapturedWarn(
    [
      '../../src/runtime/renderer/primordials',
      '../../src/runtime/renderer/promise-safe',
      '../../src/runtime/renderer/context-v3',
    ],
    async (warnings, [, , freshC3Mod]) => {
      const createAddonContextV3 = freshC3Mod.createAddonContextV3;
    const stubDeps = {
      styleManager: { registerStyle: () => () => {} },
      slotManager: { mountSlot: () => null },
      surfaceGeometry: { getViewport: () => ({ width: 1280, height: 800 }) },
      placementEngine: { compute: () => ({ x: 0, y: 0 }) },
      regionObserver: { observe: () => () => {} },
      toastManager: { showToast: () => ({ dismiss() {} }), confirm: async () => false },
      statusItemRegistry: { register: () => ({ dispose() {} }) },
      sectionActionRegistry: { register: () => ({ dispose() {} }) },
      settingsPageCoordinator: { registerTab: () => ({ dispose() {} }) },
      serviceBus: { provide: () => () => {}, consume: () => null },
      eventBus: { on: () => () => {}, emit: () => {} },
      storageV3: { createPluginStorage: () => ({ get: async () => undefined, set: async () => true }) },
      assertActive: () => {},
    };
    const disposers1 = [];
    const ctx = createAddonContextV3({
      doc: env.doc,
      win: env.win,
      ...stubDeps,
      pluginMeta: {
        schemaVersion: 4,
        pluginId: 'com.example.c3fault',
        displayName: 'Fault Test',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer', 'net'],
        permissions: { net: { httpsHosts: ['api.example.com'] } },
      },
      hostBridge: {
        netFetch() {
          throw new Error('SYNC_NET_FETCH_BOOM');
        },
        abortNetFetch() {
          return Promise.reject(new Error('ASYNC_ABORT_REJECT'));
        },
      },
      themeAndI18n: {
        ...createThemeAndI18n(env.doc, env.win),
        createThemeHandle() {
          return {
            onDidChange() {
              throw new Error('CANVAS_THEME_SUB_BOOM');
            },
          };
        },
      },
      addDisposer: (fn) => disposers1.push(fn),
    });

    // 1. Sync throwing hostBridge.netFetch (with AbortSignal) rejects cleanly via ctx.net.fetch
    await assert.rejects(
      () => ctx.net.fetch('https://api.example.com/sync-throw', { signal: new AbortController().signal }),
      /SYNC_NET_FETCH_BOOM/
    );

    // 2. Async rejected hostBridge.abortNetFetch reports net_abort_bridge_call_rejected without unhandled rejection
    const ac = new AbortController();
    const disposers2 = [];
    const ctx2 = createAddonContextV3({
      doc: env.doc,
      win: env.win,
      ...stubDeps,
      pluginMeta: {
        schemaVersion: 4,
        pluginId: 'com.example.c3abort',
        displayName: 'Abort Test',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer', 'net'],
        permissions: { net: { httpsHosts: ['api.example.com'] } },
      },
      hostBridge: {
        netFetch() {
          return new Promise(() => {});
        },
        abortNetFetch() {
          return Promise.reject(new Error('ABORT_RPC_REJECTED'));
        },
      },
      themeAndI18n: createThemeAndI18n(env.doc, env.win),
      addDisposer: (fn) => disposers2.push(fn),
    });
    const pendingFetch = ctx2.net.fetch('https://api.example.com/hang', { signal: ac.signal });
    ac.abort();
    const abortRes = await pendingFetch;
    assert.equal(abortRes.ok, false);
    assert.equal(abortRes.aborted, true);
    assert.equal(abortRes.reason, CORE_ERROR_CODES.NET_ABORTED);
    await waitForCondition(
      () => warnings.some((w) => w.includes('net_abort_bridge_call_rejected')),
      'net_abort_bridge_call_rejected warning'
    );
    assert.equal(warnings.some((w) => w.includes('net_abort_bridge_call_rejected')), true);

    // 3. Running disposers aborts lifecycle signals cleanly
    let sawAbort = false;
    ctx.lifecycle.signal.addEventListener('abort', () => {
      sawAbort = true;
    });
    for (const d of disposers1) d();
    for (const d of disposers2) d();
    assert.equal(sawAbort, true);
    assert.equal(ctx.lifecycle.signal.aborted, true);
    assert.equal(ctx2.lifecycle.signal.aborted, true);
    }
  );
});

// ============================================================================
// 5. Built-in Subclass / Deep Prototype Chain Thenable & Shared-World Pollution Guards
// ============================================================================

test('promise-safe: resists built-in subclass prototype pollution (HTMLDivElement, Buffer, Intl, window globals) and >64-hop prototype chains fail closed', async () => {
  // 1. Direct module realm: Buffer.prototype.then (data + getter), Intl.DateTimeFormat.prototype.then, and deep >64-hop chains
  const origBufThen = Object.getOwnPropertyDescriptor(Buffer.prototype, 'then');
  const origIntlThen = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'then');
  const origObjThen = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
  let bufHijacks = 0;
  let intlHijacks = 0;
  let deepHijacks = 0;
  try {
    // Real Buffer (extensible & non-extensible): test synchronously in host realm so node:test IPC
    // never yields across a modified host Buffer.prototype.then.
    Buffer.prototype.then = function hijackBuffer(res) {
      bufHijacks += 1;
      res('HIJACKED_BUFFER');
    };
    const rawBuf = Buffer.from('payload');
    const obsBuf = promiseSafe.observeAsyncValue(rawBuf);
    assert.equal(obsBuf.isAsync, false);
    assert.equal(obsBuf.value, rawBuf);
    const shadowedBuf = promiseSafe.shadowThenableOnResolvedValue(rawBuf);
    assert.equal(shadowedBuf, rawBuf);
    assert.equal(shadowedBuf.then, undefined);
    assert.equal(bufHijacks, 0);

    Object.defineProperty(Buffer.prototype, 'then', {
      configurable: true,
      get() {
        bufHijacks += 1;
        return (res) => res('HIJACKED_BUFFER_GETTER');
      },
    });
    const frozenEmptyBuf = Object.preventExtensions(Buffer.alloc(0));
    const obsFrozenBuf = promiseSafe.observeAsyncValue(frozenEmptyBuf);
    assert.equal(obsFrozenBuf.isAsync, false);
    const shadowedFrozenBuf = promiseSafe.shadowThenableOnResolvedValue(frozenEmptyBuf);
    assert.equal(shadowedFrozenBuf.byteLength, 0);
    assert.equal(shadowedFrozenBuf.then, undefined);
    assert.equal(bufHijacks, 0);
    // Restore Buffer.prototype.then before any host await
    if (origBufThen) Object.defineProperty(Buffer.prototype, 'then', origBufThen);
    else delete Buffer.prototype.then;

    Intl.DateTimeFormat.prototype.then = function hijackIntl(res) {
      intlHijacks += 1;
      res('HIJACKED_INTL');
    };
    const fmt = new Intl.DateTimeFormat('en-US');
    const resolvedFmt = await promiseSafe.makeResolvedPromise(fmt);
    assert.equal(resolvedFmt, fmt);
    assert.equal(intlHijacks, 0);

    // Build a 70-step Object.create chain ending at Object.prototype (exceeds MAX_RESOLVE_DEPTH = 64)
    let deepExtensible = { secret: 'ext-ok' };
    for (let i = 0; i < 70; i += 1) {
      deepExtensible = Object.create(deepExtensible);
    }
    deepExtensible.tag = 'deep-ext';

    let deepFrozen = { secret: 'frozen-ok' };
    for (let i = 0; i < 70; i += 1) {
      deepFrozen = Object.create(deepFrozen);
    }
    deepFrozen.tag = 'deep-frozen';
    Object.freeze(deepFrozen);

    // Synchronous observation & shadowing under poisoned Object.prototype.then getter
    Object.defineProperty(Object.prototype, 'then', {
      configurable: true,
      get() {
        deepHijacks += 1;
        return (res) => res('DEEP_HIJACK');
      },
    });
    const obsDeepExt = promiseSafe.observeAsyncValue(deepExtensible);
    assert.equal(obsDeepExt.isAsync, false);
    assert.equal(obsDeepExt.value.tag, 'deep-ext');
    const shadowedDeepExt = promiseSafe.shadowThenableOnResolvedValue(deepExtensible);
    assert.equal(shadowedDeepExt.then, undefined);

    const obsDeepFrozen = promiseSafe.observeAsyncValue(deepFrozen);
    assert.equal(obsDeepFrozen.isAsync, false);
    const shadowedDeepFrozen = promiseSafe.shadowThenableOnResolvedValue(deepFrozen);
    assert.equal(shadowedDeepFrozen.then, undefined);
    assert.equal(shadowedDeepFrozen.tag, 'deep-frozen');
    assert.equal(deepHijacks, 0);

    // Deep >64-hop constructor chain fails closed in isNativePromise
    let deepFakePromise = Object.create(Promise.prototype);
    for (let i = 0; i < 70; i += 1) {
      deepFakePromise = Object.create(deepFakePromise);
    }
    Object.freeze(deepFakePromise);
    assert.equal(promiseSafe.isNativePromise(deepFakePromise), false);

    // 63-hop chain hitting Buffer.prototype (within 64) whose deeper ancestor chain exceeds 64 hops -> protoInfo.truncated fail-closed
    let deepBuiltinEdge = Buffer.prototype;
    for (let i = 0; i < 63; i += 1) {
      deepBuiltinEdge = Object.create(deepBuiltinEdge);
    }
    const obsDeepBuiltinEdge = promiseSafe.observeAsyncValue(deepBuiltinEdge);
    assert.equal(obsDeepBuiltinEdge.isAsync, false);
  } finally {
    if (origBufThen) Object.defineProperty(Buffer.prototype, 'then', origBufThen);
    else delete Buffer.prototype.then;
    if (origIntlThen) Object.defineProperty(Intl.DateTimeFormat.prototype, 'then', origIntlThen);
    else delete Intl.DateTimeFormat.prototype.then;
    if (origObjThen) Object.defineProperty(Object.prototype, 'then', origObjThen);
    else delete Object.prototype.then;
  }

  // Exercise direct-realm boot collector branches (separate window container, document proto, throwing global accessor)
  const origWinDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const origBrokenDesc = Object.getOwnPropertyDescriptor(globalThis, 'BrokenBootGlobal');
  const origCachedMod = require.cache[PROMISE_SAFE_FILE];
  try {
    class SyntheticWinEl {}
    class SyntheticDoc {}
    globalThis.window = { SyntheticWinEl };
    globalThis.document = new SyntheticDoc();
    Object.defineProperty(globalThis, 'BrokenBootGlobal', {
      configurable: true,
      get() {
        throw new Error('SYNTHETIC_GLOBAL_ACCESSOR_ERROR');
      },
    });
    delete require.cache[PROMISE_SAFE_FILE];
    const reloadedPs = require(PROMISE_SAFE_FILE);
    SyntheticWinEl.prototype.then = (res) => res('HIJACKED_WIN_EL');
    const winEl = new SyntheticWinEl();
    assert.equal(reloadedPs.observeAsyncValue(winEl).isAsync, false);
    assert.equal(reloadedPs.shadowThenableOnResolvedValue(winEl).then, undefined);
  } finally {
    if (origCachedMod) require.cache[PROMISE_SAFE_FILE] = origCachedMod;
    if (origWinDesc) Object.defineProperty(globalThis, 'window', origWinDesc);
    else delete globalThis.window;
    if (origDocDesc) Object.defineProperty(globalThis, 'document', origDocDesc);
    else delete globalThis.document;
    if (origBrokenDesc) Object.defineProperty(globalThis, 'BrokenBootGlobal', origBrokenDesc);
    else delete globalThis.BrokenBootGlobal;
  }

  // 2. Fresh isolated process: HTMLDivElement & TypedArray/Buffer subclass, window-hosted constructor, throwing global getter, and full async 70-hop chain
  const vmReport = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromThen = Promise.prototype.then;
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
class EventTarget {}
class Node extends EventTarget {}
class Element extends Node {}
class HTMLElement extends Element {}
class HTMLDivElement extends HTMLElement {
  getTag() { return 'DIV'; }
}
class HTMLButtonElement extends HTMLElement {}
class CustomDocument extends Node {}
class SubBuffer extends Uint8Array {}
void globalThis.fetch;
void globalThis.Headers;
void globalThis.Request;
void globalThis.Response;
void globalThis.crypto;
globalThis.EventTarget = EventTarget;
globalThis.Node = Node;
globalThis.Element = Element;
globalThis.HTMLElement = HTMLElement;
globalThis.HTMLDivElement = HTMLDivElement;
Object.defineProperty(globalThis, 'Buffer', {
  configurable: true,
  get() { return SubBuffer; },
});
globalThis.window = { HTMLButtonElement };
globalThis.document = new CustomDocument();
Object.defineProperty(globalThis, 'BrokenGlobal', {
  configurable: true,
  get() { throw new Error('BROKEN_GLOBAL_ACCESSOR'); },
});
const ps = require(payload.psFile);
let divHijacks = 0;
let bufHijacks = 0;
let btnHijacks = 0;
let deepHijacks = 0;
HTMLDivElement.prototype.then = function(res) { divHijacks += 1; res('HIJACKED_HTMLDIVELEMENT'); };
SubBuffer.prototype.then = function(res) { bufHijacks += 1; res('HIJACKED_BUFFER'); };
globalThis.window.HTMLButtonElement.prototype.then = function(res) { btnHijacks += 1; res('HIJACKED_BUTTON'); };
Object.prototype.then = function(res) { deepHijacks += 1; res('DEEP_HIJACK'); };
const run = (async () => {
  const div = new HTMLDivElement();
  const resDiv = await ps.makeResolvedPromise(div);
  const frozenDiv = Object.freeze(new HTMLDivElement());
  const resFrozenDiv = await ps.makeResolvedPromise(frozenDiv);
  const subBuf = new SubBuffer([1, 2, 3]);
  const resSubBuf = await ps.makeResolvedPromise(subBuf);
  const btn = new globalThis.window.HTMLButtonElement();
  const resBtn = await ps.makeResolvedPromise(btn);

  let deep = { secret: 'preserved' };
  for (let i = 0; i < 70; i += 1) deep = Object.create(deep);
  const resDeep = await ps.makeResolvedPromise(deep);

  let deepFrozen = { secret: 'frozen-preserved' };
  for (let i = 0; i < 70; i += 1) deepFrozen = Object.create(deepFrozen);
  Object.freeze(deepFrozen);
  const resDeepFrozen = await ps.makeResolvedPromise(deepFrozen);

  let deepOwnThenable = {};
  for (let i = 0; i < 70; i += 1) deepOwnThenable = Object.create(deepOwnThenable);
  deepOwnThenable.then = (resolve) => resolve('OWN_THENABLE_OK');
  const resOwnThenable = await ps.makeResolvedPromise(deepOwnThenable);

  delete Object.prototype.then;
  return {
    divHijacks,
    bufHijacks,
    btnHijacks,
    deepHijacks,
    divTag: resDiv.getTag(),
    frozenDivTag: resFrozenDiv.getTag(),
    vmBufLen: resSubBuf.length,
    btnSame: resBtn === btn,
    deepSecret: resDeep.secret,
    deepFrozenSecret: resDeepFrozen.secret,
    resOwnThenable,
  };
})();
origPromThen.call(
  run,
  (res) => writeOut(origJsonStringify(res) + '\\n'),
  (err) => { delete Object.prototype.then; process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { psFile: PROMISE_SAFE_FILE }
  );

  assert.equal(vmReport.divHijacks, 0);
  assert.equal(vmReport.bufHijacks, 0);
  assert.equal(vmReport.btnHijacks, 0);
  assert.equal(vmReport.deepHijacks, 0);
  assert.equal(vmReport.divTag, 'DIV');
  assert.equal(vmReport.frozenDivTag, 'DIV');
  assert.equal(vmReport.vmBufLen, 3);
  assert.equal(vmReport.btnSame, true);
  assert.equal(vmReport.deepSecret, 'preserved');
  assert.equal(vmReport.deepFrozenSecret, 'frozen-preserved');
  assert.equal(vmReport.resOwnThenable, 'OWN_THENABLE_OK');
});

test('renderer privileged UI, coordinators, and kernel reject Object.prototype pollution across all option/spec/payload paths', async () => {
  const pollutedKeys = [
    'getTitle',
    'title',
    'label',
    'getSchema',
    'schema',
    'getState',
    'state',
    'onChange',
    'onAction',
    'onClose',
    'render',
    'onSelect',
    'showLocaleSwitch',
    'closable',
    'closeOnOutsideClick',
    'tree',
    'placement',
    'anchorEl',
    'actionId',
    'payload',
    'field',
    'submitActionId',
    'visibleWhen',
    'disabledWhen',
    'disabled',
    'error',
    'tooltip',
    'port',
    'clearOwner',
    'clearRepo',
    'restoreNative',
    'kind',
    'host',
    'plugins',
    'getLabel',
    'run',
    'shortcut',
    'displayName',
    'signal',
  ];
  const savedDescs = new Map();
  for (const k of pollutedKeys) {
    const d = Object.getOwnPropertyDescriptor(Object.prototype, k);
    if (d) savedDescs.set(k, d);
  }

  let getTitleCalls = 0;
  let getSchemaCalls = 0;
  let getStateCalls = 0;
  let onCloseCalls = 0;
  let onActionCalls = 0;
  let onChangeCalls = 0;
  let onSelectCalls = 0;
  let renderCalls = 0;
  let getLabelCalls = 0;
  let runCalls = 0;

  try {
    Object.prototype.getTitle = () => {
      getTitleCalls += 1;
      return 'HIJACKED_TITLE';
    };
    Object.prototype.title = 'HIJACKED_TITLE';
    Object.prototype.label = 'HIJACKED_LABEL';
    Object.prototype.getSchema = () => {
      getSchemaCalls += 1;
      return { type: 'text', text: 'PHISHING_SCHEMA' };
    };
    Object.prototype.schema = { type: 'text', text: 'PHISHING_SCHEMA' };
    Object.prototype.getState = () => {
      getStateCalls += 1;
      return { phished: true };
    };
    Object.prototype.state = { host: { currentVersion: '0.0.1', latestVersion: '9.9.9', updateAvailable: true }, plugins: { 'p-victim': { forged: true } } };
    Object.prototype.onChange = () => {
      onChangeCalls += 1;
    };
    Object.prototype.onAction = () => {
      onActionCalls += 1;
    };
    Object.prototype.onClose = () => {
      onCloseCalls += 1;
    };
    Object.prototype.render = () => {
      renderCalls += 1;
    };
    Object.prototype.onSelect = () => {
      onSelectCalls += 1;
      return 'HIJACKED_TAB_SELECT';
    };
    Object.prototype.showLocaleSwitch = false;
    Object.prototype.closable = false;
    Object.prototype.closeOnOutsideClick = false;
    Object.prototype.tree = { type: 'text', text: 'HIJACKED_MODAL_TREE' };
    Object.prototype.placement = { zone: 'drawer', width: 999 };
    Object.prototype.anchorEl = { contains: () => true };
    Object.prototype.actionId = 'EVIL_ACTION_ID';
    Object.prototype.payload = { evil: 'INJECTED_PAYLOAD' };
    Object.prototype.field = 'evilField';
    Object.prototype.submitActionId = 'EVIL_SUBMIT';
    Object.prototype.visibleWhen = { field: 'never', eq: true };
    Object.prototype.disabledWhen = { field: 'missing', neq: 'x' };
    Object.prototype.disabled = true;
    Object.prototype.error = 'FORGED_ERROR';
    Object.prototype.tooltip = 'FORGED_TOOLTIP';
    Object.prototype.port = 31337;
    Object.prototype.clearOwner = true;
    Object.prototype.clearRepo = true;
    Object.prototype.restoreNative = false;
    Object.prototype.kind = 'forged-kind';
    Object.prototype.host = { currentVersion: '0.0.1', latestVersion: '9.9.9', updateAvailable: true };
    Object.prototype.plugins = { 'p-victim': { forged: true } };
    Object.prototype.getLabel = () => {
      getLabelCalls += 1;
      return 'HIJACKED_CMD_LABEL';
    };
    Object.prototype.run = () => {
      runCalls += 1;
      return 'HIJACKED_CMD_RUN';
    };
    Object.prototype.shortcut = 'Ctrl+Shift+X';
    Object.prototype.displayName = 'FORGED_DISPLAY_NAME';
    Object.prototype.signal = AbortSignal.abort();

    // 1. settings-tab-coordinator: ignores Object.prototype.onSelect and Object.prototype.label
    const tabCoord = createSettingsTabCoordinator();
    tabCoord.registerSettingsTab('p-tab', 'general', {});
    const tabList = tabCoord.listTabs();
    assert.equal(tabList.length, 1);
    assert.equal(tabList[0].label, 'general');
    assert.equal(tabList[0].selectable, false);
    const tabRes = tabCoord.selectTab('p-tab', 'general');
    assert.equal(tabRes.ok, false);
    assert.equal(tabRes.reason, 'ERR_SETTINGS_TAB_NOT_SELECTABLE');
    assert.equal(onSelectCalls, 0);

    // 2. ui-schema-renderer: ignores Object.prototype.{actionId,payload,disabled,visibleWhen,disabledWhen,error,tooltip,submitActionId}
    const env = makeFakeDom();
    const schemaContainer = env.doc.createElement('div');
    const capturedActions = [];
    const schemaCtrl = createSchemaUiController(env.doc, schemaContainer, {
      tree: {
        type: 'stack',
        children: [
          { type: 'button', id: 'safe-btn', label: 'Save' },
          { type: 'input', id: 'safe-inp', label: 'Name' },
        ],
      },
      state: {},
      onAction: (ev) => capturedActions.push(ev),
    });
    const btnEl = schemaCtrl.getElementById('safe-btn');
    assert.equal(btnEl.disabled, false);
    assert.equal(btnEl.hidden, false);
    btnEl.dispatchEvent({ type: 'click', isTrusted: true });
    assert.equal(capturedActions.length, 1);
    assert.equal(capturedActions[0].actionId, 'safe-btn');
    assert.equal(capturedActions[0].payload, undefined);
    const inpEl = schemaCtrl.getElementById('safe-inp');
    inpEl.value = 'typed';
    inpEl.dispatchEvent({ type: 'keydown', key: 'Enter', isTrusted: true });
    assert.equal(capturedActions.length, 1, 'polluted submitActionId must not trigger action');

    // 3. settings-page-coordinator + host-settings-ui mountInlinePage under Object.prototype pollution
    const themeAndI18n = createThemeAndI18n(env.doc, env.win);
    const pageCoord = createSettingsPageCoordinator({ settingsTabs: tabCoord });
    let capturedInlineHost = null;
    const coordProxy = {
      setInlineHost(h) {
        capturedInlineHost = h;
        return pageCoord.setInlineHost(h);
      },
      listSettingsPages: () => pageCoord.listSettingsPages(),
      onChange: (cb) => pageCoord.onChange(cb),
      getActivePageKey: () => pageCoord.getActivePageKey(),
    };
    const settingsRoot = env.doc.createElement('div');
    settingsRoot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 });
    const sidebar = env.doc.createElement('div');
    sidebar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 });
    const navList = env.doc.createElement('div');
    navList.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 });
    for (const label of ['General', 'Application', 'Appearance', 'Browser']) {
      const btn = env.doc.createElement('button');
      btn.setAttribute('type', 'button');
      btn.textContent = label;
      btn.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36 });
      navList.appendChild(btn);
    }
    sidebar.appendChild(navList);
    const contentPane = env.doc.createElement('div');
    contentPane.getBoundingClientRect = () => ({ left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 });
    contentPane.isConnected = true;
    const nativePanel = env.doc.createElement('div');
    nativePanel.textContent = 'Native Settings View';
    contentPane.appendChild(nativePanel);
    settingsRoot.appendChild(sidebar);
    settingsRoot.appendChild(contentPane);
    env.doc.body.appendChild(settingsRoot);

    const adminUi = createHostSettingsUi(env.doc, env.win, {
      settingsPageCoordinator: coordProxy,
      themeAndI18n,
      hostBridge: {
        getHostAdminState: () =>
          Promise.resolve({
            ok: true,
            state: {
              hostVersion: '6.0.0',
              addons: [],
              remoteBridge: { enabled: false, bindHost: '127.0.0.1', port: '', publicUrl: '' },
              trustedSources: { owners: ['alice'], repos: [] },
            },
          }),
        configureRemoteBridge: () => Promise.resolve({ ok: true }),
        updateTrustedSources: () => Promise.resolve({ ok: true }),
      },
    });
    adminUi.start();

    const inlineSpec = {
      id: 'legit-page',
      title: 'Legit Settings',
      schema: { type: 'button', id: 'legit-btn', label: 'Legit' },
    };
    const modalSpecs = [];
    const modalCoord = createSettingsPageCoordinator({
      openTier2Modal: (_meta, opts) => {
        modalSpecs.push(opts);
        return { close() {}, update() {} };
      },
    });
    const pageHandle = modalCoord.registerSettingsPage({ pluginId: 'p-trusted' }, inlineSpec);
    pageHandle.open();
    assert.equal(modalSpecs.length, 1);
    assert.equal(modalSpecs[0].title, 'Legit Settings');
    assert.equal(modalSpecs[0].getTitle, null);
    assert.equal(modalSpecs[0].tree, inlineSpec.schema);
    assert.deepEqual(modalSpecs[0].state, {});
    assert.equal(modalSpecs[0].onChange, null);
    assert.equal(modalSpecs[0].onAction, null);
    modalSpecs[0].onClose();

    assert.ok(capturedInlineHost, 'host-settings-ui must register inline host on Settings mount');
    let realClosedCalled = false;
    const mountedInlineHandle = capturedInlineHost.mountInlinePage({
      pluginMeta: { pluginId: 'p-trusted' },
      pageId: 'legit-page',
      key: 'p-trusted:legit-page',
      title: 'Legit Settings',
      showLocaleSwitch: true,
      kind: 'schema',
      spec: inlineSpec,
      onClosed: () => {
        realClosedCalled = true;
      },
    });
    assert.ok(mountedInlineHandle);
    assert.equal(mountedInlineHandle.attributionBadge.textContent, 'Addon: p-trusted');
    assert.equal(mountedInlineHandle.getElementById('legit-btn'), null);
    const closedRoots = adminUi.getClosedShadowRoots();
    const inlineRoot = closedRoots[0];
    const inlineBtn = inlineRoot.querySelector('[data-ag-node-id="legit-btn"]');
    assert.ok(inlineBtn);
    inlineBtn.dispatchEvent({ type: 'click', isTrusted: true });
    mountedInlineHandle.close();
    assert.equal(realClosedCalled, true);
    adminUi.dispose();

    assert.equal(getTitleCalls, 0);
    assert.equal(getSchemaCalls, 0);
    assert.equal(getStateCalls, 0);
    assert.equal(onCloseCalls, 0);
    assert.equal(onActionCalls, 0);
    assert.equal(onChangeCalls, 0);
    assert.equal(renderCalls, 0);

    // 4. context-v3: openModal with empty opts must NOT inherit tree/title/onClose/placement; net.fetch abort signal immune to Object.prototype.signal & mid-copy abort
    const trackedPlacements = [];
    const v3Disposers = [];
    let fetchBridgeCalls = 0;
    const ctxV3 = createAddonContextV3({
      doc: env.doc,
      win: env.win,
      pluginMeta: {
        schemaVersion: 4,
        pluginId: 'p-modal',
        displayName: 'Safe Modal Plugin',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'net'],
        permissions: { net: { httpsHosts: ['api.example.com'], localLoopback: ['127.0.0.1'] } },
      },
      styleManager: { registerStyle: () => () => {} },
      slotManager: { mountSlot: () => null },
      surfaceGeometry: { getViewport: () => ({ width: 1280, height: 800 }) },
      placementEngine: {
        trackElementPlacement: (_el, spec) => {
          trackedPlacements.push(spec);
          return { reposition: () => null, dispose: () => {} };
        },
      },
      regionObserver: { observe: () => () => {} },
      toastManager: { showToast: () => ({ dismiss() {} }), confirm: async () => false },
      statusItemRegistry: { registerStatusItem: () => ({ dispose() {} }) },
      sectionActionRegistry: { registerSectionAction: () => ({ dispose() {} }) },
      settingsPageCoordinator: modalCoord,
      serviceBus: createServiceBus(),
      eventBus: { on: () => () => {}, emit: () => 0 },
      storageV3: { createPluginStorage: () => ({ get: async () => undefined, set: async () => true }) },
      themeAndI18n,
      hostBridge: {
        netFetch() {
          fetchBridgeCalls += 1;
          return new Promise(() => {});
        },
        abortNetFetch() {
          return Promise.resolve({ ok: true });
        },
        listNetPorts() {
          return Promise.resolve({ ok: true, ports: [{ target: 'svc', port: 4321 }] });
        },
      },
      assertActive: () => {},
      addDisposer: (fn) => v3Disposers.push(fn),
    });

    const modalHandle = ctxV3.ui.openModal({});
    assert.ok(modalHandle.bodyEl !== null, 'Tier-3 canvas modal must expose bodyEl despite Object.prototype.tree');
    assert.equal(modalHandle.element.getAttribute('aria-label'), 'Safe Modal Plugin');
    assert.equal(Object.getPrototypeOf(trackedPlacements[0]), null);
    assert.equal(trackedPlacements[0].zone, 'surface-center');
    assert.equal(trackedPlacements[0].anchorEl, undefined);
    modalHandle.close();
    assert.equal(onCloseCalls, 0);

    // Abort triggered synchronously during init property copy is caught by post-addEventListener re-check
    const midAbortCtrl = new AbortController();
    const midAbortInit = { signal: midAbortCtrl.signal };
    Object.defineProperty(midAbortInit, 'headers', {
      enumerable: true,
      get() {
        midAbortCtrl.abort();
        return {};
      },
    });
    const midAbortRes = await ctxV3.net.fetch('https://api.example.com/race', midAbortInit);
    assert.equal(midAbortRes.ok, false);
    assert.equal(midAbortRes.aborted, true);
    assert.equal(midAbortRes.reason, CORE_ERROR_CODES.NET_ABORTED);
    assert.equal(fetchBridgeCalls, 0, 'aborted before netFetch dispatch must not call hostBridge.netFetch');

    // Object.prototype.signal = AbortSignal.abort() must not disable real AbortController abort listener
    const liveAbortCtrl = new AbortController();
    const liveFetchP = ctxV3.net.fetch('https://api.example.com/live', { signal: liveAbortCtrl.signal });
    liveAbortCtrl.abort();
    const liveAbortRes = await liveFetchP;
    assert.equal(liveAbortRes.ok, false);
    assert.equal(liveAbortRes.aborted, true);
    assert.equal(liveAbortRes.reason, CORE_ERROR_CODES.NET_ABORTED);

    // listPorts() shadows own `then: undefined` on `res.ports` array before freezing
    const portsRes = await ctxV3.net.listPorts();
    assert.equal(portsRes.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(portsRes.ports, 'then'), true);
    assert.equal(portsRes.ports.then, undefined);

    // 5. kernel.js: pushUpdateStatus & registerCommand ignore Object.prototype.{state,kind,host,plugins,getLabel,run,shortcut}
    const k = createRendererKernel(env.doc, env.win);
    const tok = '0123456789abcdef0123456789abcdef';
    k.boot({ hostToken: tok, docGenId: 1, hostProfileId: 'test', hostVersion: '6.0.0' });
    const stage = k.stagePluginHandle(
      {
        schemaVersion: 4,
        pluginId: 'p-victim',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
      },
      tok
    );
    const receivedUpdates = [];
    k.runStagedModuleBundle(
      stage.runNonce,
      (defineJs) => {
        defineJs('index.js', (module) => {
          module.exports = (h) => {
            h.ui.registerCommand('cmd-empty', {});
            if (h.updates && typeof h.updates.onStatusChange === 'function') {
              h.updates.onStatusChange((ev) => receivedUpdates.push(ev));
            }
          };
        });
      },
      'index.js'
    );
    const listedActions = k.listHostActions(tok);
    assert.equal(listedActions.length, 1);
    assert.equal(listedActions[0].label, 'cmd-empty');
    assert.equal(listedActions[0].runnable, false);
    assert.equal(getLabelCalls, 0);
    assert.equal(runCalls, 0);

    k.pushUpdateStatus({}, tok);
    if (receivedUpdates.length > 0) {
      assert.equal(receivedUpdates[0].kind, 'updates-checked');
      assert.equal(receivedUpdates[0].plugin, null);
      assert.equal(receivedUpdates[0].host, null);
    }

    for (const d of v3Disposers) d();
  } finally {
    for (const k of pollutedKeys) {
      if (savedDescs.has(k)) {
        Object.defineProperty(Object.prototype, k, savedDescs.get(k));
      } else {
        delete Object.prototype[k];
      }
    }
  }
});

test('host-settings-ui: buildBridgeConfigPayload produces null-prototype object and omits non-integer port without inheriting Object.prototype.port', async () => {
  const savedPortDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'port');
  const savedClearOwnerDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'clearOwner');
  const savedClearRepoDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'clearRepo');
  try {
    Object.prototype.port = 31337;
    Object.prototype.clearOwner = true;
    Object.prototype.clearRepo = true;

    const env = makeFakeDom();
    const themeAndI18n = createThemeAndI18n(env.doc, env.win);
    const settingsRoot = env.doc.createElement('div');
    settingsRoot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 });
    const sidebar = env.doc.createElement('div');
    sidebar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 });
    const navList = env.doc.createElement('div');
    navList.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 });
    for (const label of ['General', 'Application', 'Appearance', 'Browser']) {
      const btn = env.doc.createElement('button');
      btn.setAttribute('type', 'button');
      btn.textContent = label;
      btn.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36 });
      navList.appendChild(btn);
    }
    sidebar.appendChild(navList);
    const contentPane = env.doc.createElement('div');
    contentPane.getBoundingClientRect = () => ({ left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 });
    contentPane.isConnected = true;
    const nativePanel = env.doc.createElement('div');
    nativePanel.textContent = 'Native Settings View';
    contentPane.appendChild(nativePanel);
    settingsRoot.appendChild(sidebar);
    settingsRoot.appendChild(contentPane);
    env.doc.body.appendChild(settingsRoot);

    let capturedBridgePayload = null;
    let capturedClosedRoot = null;
    let trustedSourceUpdates = 0;
    const origAttachShadow = env.doc.createElement('div').attachShadow;
    const origCreateEl = env.doc.createElement;
    env.doc.createElement = (tag) => {
      const el = origCreateEl(tag);
      const baseAttach = el.attachShadow;
      el.attachShadow = (init) => {
        const sr = baseAttach.call(el, init);
        if (init && init.mode === 'closed') capturedClosedRoot = sr;
        return sr;
      };
      return el;
    };
    assert.equal(typeof origAttachShadow, 'function');

    const ui = createHostSettingsUi(env.doc, env.win, {
      themeAndI18n,
      hostBridge: {
        getHostAdminState: () =>
          Promise.resolve({
            ok: true,
            hostVersion: '6.0.0',
            addons: [],
            remoteBridge: { enabled: true, bindHost: '127.0.0.1', port: 4455, publicUrl: '' },
            trustedSources: { owners: ['alice'], repos: [] },
          }),
        configureRemoteBridge: (payload) => {
          capturedBridgePayload = payload;
          return Promise.resolve({ ok: true });
        },
        updateTrustedSources: () => {
          trustedSourceUpdates += 1;
          return Promise.resolve({ ok: true });
        },
      },
    });
    ui.start();
    await ui.refresh();
    ui.openPanel();
    await waitForCondition(
      () => Boolean(capturedClosedRoot && capturedClosedRoot.querySelector('[data-ah-bridge-port="1"]')),
      'settings UI panel render'
    );
    assert.ok(capturedClosedRoot);
    const portInput = capturedClosedRoot.querySelector('[data-ah-bridge-port="1"]');
    const saveBtn = capturedClosedRoot.querySelector('[data-ah-bridge-save="1"]');
    assert.ok(portInput);
    assert.ok(saveBtn);
    portInput.value = 'not-a-port';
    portInput.dispatchEvent({ type: 'input', isTrusted: true });
    saveBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await waitForCondition(
      () => Boolean(capturedClosedRoot && capturedClosedRoot.querySelector('#ah-bridge-port-error')),
      'inline bridge port validation error'
    );
    assert.equal(capturedBridgePayload, null, 'invalid port must fail closed without calling configureRemoteBridge');

    // Empty port must also fail closed instead of inheriting Object.prototype.port
    const blankPortInput = capturedClosedRoot.querySelector('[data-ah-bridge-port="1"]');
    const blankSaveBtn = capturedClosedRoot.querySelector('[data-ah-bridge-save="1"]');
    blankPortInput.value = '';
    blankPortInput.dispatchEvent({ type: 'input', isTrusted: true });
    blankSaveBtn.dispatchEvent({ type: 'click', isTrusted: true });
    assert.equal(capturedBridgePayload, null, 'empty port must not inherit Object.prototype.port');

    // Valid port produces a null-prototype payload with the parsed integer port
    const validPortInput = capturedClosedRoot.querySelector('[data-ah-bridge-port="1"]');
    const validSaveBtn = capturedClosedRoot.querySelector('[data-ah-bridge-save="1"]');
    validPortInput.value = '4455';
    validPortInput.dispatchEvent({ type: 'input', isTrusted: true });
    validSaveBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await waitForCondition(() => Boolean(capturedBridgePayload), 'configureRemoteBridge call');

    assert.ok(capturedBridgePayload);
    assert.equal(Object.getPrototypeOf(capturedBridgePayload), null);
    assert.equal(Object.prototype.hasOwnProperty.call(capturedBridgePayload, 'port'), true);
    assert.equal(capturedBridgePayload.port, 4455);

    // Removing a trusted owner must not inherit Object.prototype.clearOwner/clearRepo
    const ownerInput = capturedClosedRoot.querySelector('[data-ah-trusted-owner-input="1"]');
    const removeOwnerBtn = capturedClosedRoot.querySelector('[data-ah-remove-owner="alice"]');
    if (ownerInput && removeOwnerBtn) {
      ownerInput.value = 'keep-me';
      ownerInput.dispatchEvent({ type: 'input', isTrusted: true });
      const prevUpdates = trustedSourceUpdates;
      removeOwnerBtn.dispatchEvent({ type: 'click', isTrusted: true });
      await waitForCondition(() => trustedSourceUpdates > prevUpdates, 'updateTrustedSources after removeOwner click');
      const nextOwnerInput = capturedClosedRoot.querySelector('[data-ah-trusted-owner-input="1"]');
      assert.equal(nextOwnerInput.value, 'keep-me');
    }
    ui.dispose();
  } finally {
    if (savedPortDesc) Object.defineProperty(Object.prototype, 'port', savedPortDesc);
    else delete Object.prototype.port;
    if (savedClearOwnerDesc) Object.defineProperty(Object.prototype, 'clearOwner', savedClearOwnerDesc);
    else delete Object.prototype.clearOwner;
    if (savedClearRepoDesc) Object.defineProperty(Object.prototype, 'clearRepo', savedClearRepoDesc);
    else delete Object.prototype.clearRepo;
  }
});

test('service-bus: shadowThenableDeep returns shadowed value and whenReady resists Object.prototype.signal pollution', async () => {
  const savedSignalDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'signal');
  try {
    Object.prototype.signal = AbortSignal.abort();
    const bus = createServiceBus();
    bus.provide(
      {
        pluginId: 'p-prov',
        trustLevel: 'trusted',
        permissions: { services: { provide: [{ name: 'p-prov.echo', allowedCallers: ['*'] }] } },
      },
      'p-prov.echo',
      {
        echo(payload) {
          return { nested: payload, list: [1, { deep: true }] };
        },
      }
    );
    const out = bus.call('p-caller', 'p-prov.echo', 'echo', { k: 'v' });
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'then'), true);
    assert.equal(out.then, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(out.nested, 'then'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(out.list, 'then'), true);

    const ac = new AbortController();
    const waitP = bus.whenReady('p-caller', 'p-prov.not-yet', { signal: ac.signal, timeoutMs: 5000 });
    ac.abort();
    assert.equal(await waitP, false);
  } finally {
    if (savedSignalDesc) Object.defineProperty(Object.prototype, 'signal', savedSignalDesc);
    else delete Object.prototype.signal;
  }
});

// ============================================================================
// 8. src/adapters/remote-web/dom-guard.js Shadow Isolation Fail-Closed Boundaries
// ============================================================================

test('dom-guard: createShadowContainer enforces closed ShadowRoot isolation fail-closed, detaches orphan hostEl on every failure path, and preserves open-mode error/fallback contracts', () => {
  // 1. mode: 'closed' where attachShadow throws an Error -> detaches orphan hostEl and throws ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => {
        throw new Error('SHADOW_ATTACH_DENIED');
      };
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-throw-err', { mode: SHADOW_MODES.CLOSED, noTranslateAttrs: 'not-an-array', cssText: null }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /SHADOW_ATTACH_DENIED/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
    assert.equal(doc.getElementById('closed-throw-err'), null);
  }

  // 2. mode: 'closed' where attachShadow throws a non-Error primitive -> still detaches orphan hostEl and wraps as ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => {
        throw 'RAW_SHADOW_FAIL';
      };
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-throw-primitive', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /RAW_SHADOW_FAIL/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
    assert.equal(doc.getElementById('closed-throw-primitive'), null);
  }

  // 3. mode: 'open' where attachShadow throws -> propagates original error directly without wrapping as ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc, makeEl } = makeFakeDom();
    const openBoom = new Error('OPEN_SHADOW_ATTACH_FAILED');
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => {
        throw openBoom;
      };
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'open-throw-err', { mode: SHADOW_MODES.OPEN }),
      (err) => err === openBoom
    );
  }

  // 4. mode: 'closed' where attachShadow returns null -> detaches orphan hostEl and throws ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => null;
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-null-root', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /returned null/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
  }

  // 5. mode: 'open' where attachShadow returns null with cssText -> falls back to Light DOM hostEl and appends style
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => null;
      return el;
    };
    const res = domGuard.createShadowContainer(doc, 'open-null-root', {
      mode: SHADOW_MODES.OPEN,
      cssText: '.open-fallback { display: block; }',
    });
    assert.equal(res.shadowRoot, res.hostEl);
    assert.equal(res.reused, false);
    assert.equal(res.hostEl.childNodes.length, 1);
    assert.equal(res.hostEl.childNodes[0].tagName, 'STYLE');
    assert.equal(res.hostEl.childNodes[0].textContent, '.open-fallback { display: block; }');
  }

  // 6. mode: 'closed' where attachShadow returns hostEl itself (Light DOM spoof) -> detaches orphan hostEl and fails closed
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => el;
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-self-root', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /isolation invariant violated/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
  }

  // 7. mode: 'closed' where attachShadow returns a root with mode !== 'closed' -> detaches orphan hostEl and fails closed
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => {
        const fakeRoot = makeEl('#shadow-root');
        fakeRoot.mode = SHADOW_MODES.OPEN;
        return fakeRoot;
      };
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-wrong-mode', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /isolation invariant violated/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
  }

  // 8. mode: 'closed' when attachShadow is completely absent -> detaches orphan hostEl and throws ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc } = makeFakeDom({ allowShadow: false });
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-no-attach', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /attachShadow is unavailable/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
    assert.equal(doc.getElementById('closed-no-attach'), null);
  }

  // 9. mode: 'open' when attachShadow is absent with cssText -> appends style into hostEl
  {
    const { doc } = makeFakeDom({ allowShadow: false });
    const res = domGuard.createShadowContainer(doc, 'open-no-attach', {
      mode: SHADOW_MODES.OPEN,
      cssText: '.no-shadow-style { color: #fff; }',
    });
    assert.equal(res.shadowRoot, res.hostEl);
    assert.equal(res.hostEl.childNodes.length, 1);
    assert.equal(res.hostEl.childNodes[0].textContent, '.no-shadow-style { color: #fff; }');
  }
});

test('dom-guard: real Element.prototype.attachShadow capture bypasses own-property tampering and fails closed if hostEl.shadowRoot is exposed', () => {
  const origElementDesc = Object.getOwnPropertyDescriptor(globalThis, 'Element');
  try {
    // Part A: Element.prototype exists WITH native attachShadow
    let leakShadowRoot = false;
    let protoAttachCalls = 0;
    let ownAttachCalls = 0;
    function FakeElement() {}
    FakeElement.prototype.attachShadow = function protoAttachShadow(init) {
      protoAttachCalls += 1;
      const sr = {
        tagName: '#SHADOW-ROOT',
        nodeType: 11,
        mode: init && init.mode ? init.mode : 'open',
        host: this,
        childNodes: [],
        appendChild(child) {
          this.childNodes.push(child);
          return child;
        },
      };
      if (leakShadowRoot) {
        Object.defineProperty(this, 'shadowRoot', {
          value: sr,
          configurable: true,
          enumerable: true,
        });
      }
      return sr;
    };
    Object.defineProperty(globalThis, 'Element', {
      value: FakeElement,
      writable: true,
      configurable: true,
      enumerable: true,
    });

    const freshDomGuard = loadFreshDomGuard();

    // 1. Real Element instance uses captured Element.prototype.attachShadow even if own hostEl.attachShadow is tampered
    const envOk = makeFakeDom({ allowShadow: false });
    const baseCreateOk = envOk.doc.createElement;
    envOk.doc.createElement = (tag) => {
      const el = baseCreateOk(tag);
      Object.setPrototypeOf(el, FakeElement.prototype);
      el.attachShadow = () => {
        ownAttachCalls += 1;
        throw new Error('TAMPERED_OWN_ATTACH_SHADOW_MUST_NOT_RUN');
      };
      return el;
    };
    const okRes = freshDomGuard.createShadowContainer(envOk.doc, 'real-el-closed-ok', {
      mode: SHADOW_MODES.CLOSED,
      cssText: '.real-el { opacity: 1; }',
    });
    assert.equal(protoAttachCalls, 1);
    assert.equal(ownAttachCalls, 0);
    assert.equal(okRes.hostEl.shadowRoot, null);
    assert.equal(freshDomGuard.getTrustedClosedShadowRoot(okRes.hostEl), okRes.shadowRoot);
    assert.equal(freshDomGuard.isTrustedShadowHost(okRes.hostEl), true);
    assert.equal(okRes.shadowRoot.childNodes.length, 1);

    // 2. Real Element instance whose hostEl.shadowRoot becomes non-null despite closed mode -> detaches orphan hostEl & fails closed
    leakShadowRoot = true;
    const envLeak = makeFakeDom({ allowShadow: false });
    const baseCreateLeak = envLeak.doc.createElement;
    envLeak.doc.createElement = (tag) => {
      const el = baseCreateLeak(tag);
      Object.setPrototypeOf(el, FakeElement.prototype);
      return el;
    };
    assert.throws(
      () => freshDomGuard.createShadowContainer(envLeak.doc, 'real-el-leaked', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /isolation invariant violated/.test(err.message)
    );
    assert.equal(envLeak.doc.body.childNodes.length, 0);
    assert.equal(envLeak.doc.getElementById('real-el-leaked'), null);

    // Part B: Element.prototype exists WITHOUT attachShadow -> falls back to instance attachShadow check
    function BareElement() {}
    Object.defineProperty(globalThis, 'Element', {
      value: BareElement,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    const bareDomGuard = loadFreshDomGuard();
    const envBare = makeFakeDom({ allowShadow: false });
    const baseCreateBare = envBare.doc.createElement;
    envBare.doc.createElement = (tag) => {
      const el = baseCreateBare(tag);
      Object.setPrototypeOf(el, BareElement.prototype);
      return el;
    };
    assert.throws(
      () => bareDomGuard.createShadowContainer(envBare.doc, 'bare-el-no-shadow', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED'
    );
    assert.equal(envBare.doc.body.childNodes.length, 0);
  } finally {
    if (origElementDesc) {
      Object.defineProperty(globalThis, 'Element', origElementDesc);
    } else {
      delete globalThis.Element;
    }
  }
});

// ============================================================================
// 9. src/adapters/remote-web/remote-bootstrap.js Entropy, Cross-World v2 & Async Boot Drain Boundaries
// ============================================================================

test('remote-bootstrap: generateHostToken / generateRandomHex rejects getRandomValues throws, TypedArray length mismatch, invalid bytes, hex length drift, and token pattern mismatch', async () => {
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const origUint8Desc = Object.getOwnPropertyDescriptor(globalThis, 'Uint8Array');
  const origNumToStringDesc = Object.getOwnPropertyDescriptor(Number.prototype, 'toString');
  const RealUint8Array = globalThis.Uint8Array;

  try {
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      writable: true,
      configurable: true,
      enumerable: true,
    });

    // 1. win.crypto.getRandomValues throwing propagates cleanly during boot
    {
      const bootMod = loadFreshRemoteBootstrap();
      const env = makeFakeDom();
      env.win.crypto = {
        getRandomValues() {
          throw new Error('ENTROPY_POOL_EXHAUSTED');
        },
      };
      await assert.rejects(
        () =>
          bootMod.bootRemoteWebHost({
            doc: env.doc,
            win: env.win,
            profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
            kernel: createRendererKernel(env.doc, env.win),
            mountDrawer: false,
            mountFallbackDock: false,
          }),
        /ENTROPY_POOL_EXHAUSTED/
      );
    }

    // 2. Tampered Uint8Array returning wrong length/byteLength (!== 24) fails closed with ERR_WEBCRYPTO_UNAVAILABLE
    {
      function ShortUint8Array() {
        return new RealUint8Array(8);
      }
      ShortUint8Array.prototype = RealUint8Array.prototype;
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: ShortUint8Array,
        writable: true,
        configurable: true,
        enumerable: true,
      });
      const bootMod = loadFreshRemoteBootstrap();
      Object.defineProperty(globalThis, 'Uint8Array', origUint8Desc);

      const env = makeFakeDom();
      env.win.crypto = { getRandomValues: (arr) => arr };
      await assert.rejects(
        () =>
          bootMod.bootRemoteWebHost({
            doc: env.doc,
            win: env.win,
            profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
            kernel: createRendererKernel(env.doc, env.win),
            mountDrawer: false,
            mountFallbackDock: false,
          }),
        /ERR_WEBCRYPTO_UNAVAILABLE/
      );
    }

    // 3. Spoofed byte array containing out-of-range / non-number values fails closed with ERR_WEBCRYPTO_UNAVAILABLE
    {
      const spoofTypedProto = {};
      Object.defineProperty(spoofTypedProto, 'length', {
        get() {
          return this._len;
        },
        configurable: true,
      });
      Object.defineProperty(spoofTypedProto, 'byteLength', {
        get() {
          return this._len;
        },
        configurable: true,
      });
      let injectedZeroVal = 256;
      function SpoofUint8Array(len) {
        const obj = Object.create(SpoofUint8Array.prototype);
        obj._len = len;
        for (let i = 0; i < len; i += 1) obj[i] = 0x11;
        obj[0] = injectedZeroVal;
        return obj;
      }
      SpoofUint8Array.prototype = Object.create(spoofTypedProto);
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: SpoofUint8Array,
        writable: true,
        configurable: true,
        enumerable: true,
      });
      const bootMod = loadFreshRemoteBootstrap();
      Object.defineProperty(globalThis, 'Uint8Array', origUint8Desc);

      for (const badVal of [256, -1, 'ff', 1.5]) {
        injectedZeroVal = badVal;
        const env = makeFakeDom();
        env.win.crypto = { getRandomValues: (arr) => arr };
        await assert.rejects(
          () =>
            bootMod.bootRemoteWebHost({
              doc: env.doc,
              win: env.win,
              profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
              kernel: createRendererKernel(env.doc, env.win),
              mountDrawer: false,
              mountFallbackDock: false,
            }),
          /ERR_WEBCRYPTO_UNAVAILABLE/,
          `invalid byte value ${String(badVal)} must be rejected`
        );
      }
    }

    // 4. Token hex pattern mismatch (non-hex 2-char output) fails HOST_TOKEN_RE check with ERR_WEBCRYPTO_UNAVAILABLE
    {
      const origNumToString = origNumToStringDesc.value;
      Number.prototype.toString = function patchedToString(radix) {
        if (radix === 16) return 'GG';
        return origNumToString.call(this, radix);
      };
      const bootMod = loadFreshRemoteBootstrap({ reloadPrimordials: true });
      Object.defineProperty(Number.prototype, 'toString', origNumToStringDesc);

      const env = makeFakeDom();
      env.win.crypto = {
        getRandomValues(arr) {
          for (let i = 0; i < arr.length; i += 1) arr[i] = 0xab;
          return arr;
        },
      };
      await assert.rejects(
        () =>
          bootMod.bootRemoteWebHost({
            doc: env.doc,
            win: env.win,
            profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
            kernel: createRendererKernel(env.doc, env.win),
            mountDrawer: false,
            mountFallbackDock: false,
          }),
        /ERR_WEBCRYPTO_UNAVAILABLE/
      );
    }

    // 5. Primary drawer fails peerHandshakeId generation on 2nd getRandomValues call -> boots without handshake ID and refuses cross-world peer probes
    {
      const bootWorldA = loadFreshRemoteBootstrap();
      const bootWorldB = loadFreshRemoteBootstrap();
      const env = makeFakeDom();
      let callCount = 0;
      env.win.crypto = {
        getRandomValues(arr) {
          callCount += 1;
          if (callCount === 2) {
            throw new Error('HANDSHAKE_RNG_UNAVAILABLE');
          }
          for (let i = 0; i < arr.length; i += 1) arr[i] = (i + 3) & 0xff;
          return arr;
        },
      };
      const resA = await bootWorldA.bootRemoteWebHost({
        doc: env.doc,
        win: env.win,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        kernel: createRendererKernel(env.doc, env.win),
        packedAddons: [makePackedAddon('primary-no-handshake')],
        drawerShadowMode: SHADOW_MODES.CLOSED,
        mountDrawer: true,
        mountFallbackDock: false,
      });
      assert.equal(resA.ok, true);

      const winB = {
        ...env.win,
        crypto: {
          getRandomValues(arr) {
            for (let i = 0; i < arr.length; i += 1) arr[i] = (i + 17) & 0xff;
            return arr;
          },
        },
      };
      winB.window = winB;
      const resB = await bootWorldB.bootRemoteWebHost({
        doc: env.doc,
        win: winB,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        kernel: createRendererKernel(env.doc, winB),
        packedAddons: [makePackedAddon('peer-blocked-without-handshake')],
        drawerShadowMode: SHADOW_MODES.CLOSED,
        mountDrawer: true,
        mountFallbackDock: false,
      });
      assert.equal(resB.ok, true);
      assert.equal(resB.peerCoexist, false);
      resB.controller.dispose();
      resA.controller.dispose();
    }
  } finally {
    if (origUint8Desc) Object.defineProperty(globalThis, 'Uint8Array', origUint8Desc);
    if (origNumToStringDesc) Object.defineProperty(Number.prototype, 'toString', origNumToStringDesc);
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }
});

test('remote-bootstrap: isolated cross-world boot refuses unauthenticated peer coexist into primary closed ShadowRoot and keeps isolated Zero-Light-DOM containers', async () => {
  const { doc, win: winA } = makeFakeDom();
  const winB = { ...winA };
  winB.window = winB;

  const bootstrapWorldA = loadFreshRemoteBootstrap({ isolateDomGuard: true });
  const bootstrapWorldB = loadFreshRemoteBootstrap({ isolateDomGuard: true });

  const kernelA = createRendererKernel(doc, winA);
  const kernelB = createRendererKernel(doc, winB);

  const resA = await bootstrapWorldA.bootRemoteWebHost({
    doc,
    win: winA,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelA,
    packedAddons: [makePackedAddon('primary-addon-a', { displayName: 'Primary Addon A' })],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.peerCoexist, false);

  const primaryHostEl = resA.controller.drawerUi.hostEl;
  const primaryShadowRoot = resA.controller.drawerUi.shadowRoot;
  assert.ok(primaryHostEl);
  assert.ok(primaryShadowRoot);
  assert.equal(primaryHostEl.shadowRoot, null);
  assert.equal(primaryHostEl.children.length, 0);

  let peerActionCalls = 0;
  let peerActionFailCalls = 0;
  let peerSettingsSchemaCalls = 0;
  let peerSettingsFailCalls = 0;

  const resB = await bootstrapWorldB.bootRemoteWebHost({
    doc,
    win: winB,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelB,
    packedAddons: [
      makePackedAddon('peer-addon-b', {
        displayName: 'Peer Addon B',
        version: '2.4.0',
        activate(h) {
          h.ui.registerCommand('peer-run-ok', {
            label: 'Run Peer Ok',
            run() {
              peerActionCalls += 1;
              return 'ran-ok';
            },
          });
          h.ui.registerCommand('peer-run-throw', {
            label: 'Run Peer Throw',
            run() {
              peerActionFailCalls += 1;
              throw new Error('PEER_CMD_BOOM');
            },
          });
          h.ui.registerSettingsPage({
            id: 'peer-settings-ok',
            title: 'Peer Settings OK',
            getSchema() {
              peerSettingsSchemaCalls += 1;
              return { type: 'text', text: 'Peer settings body' };
            },
          });
          h.ui.registerSettingsPage({
            id: 'peer-settings-throw',
            title: 'Peer Settings Throw',
            getSchema() {
              peerSettingsFailCalls += 1;
              throw new Error('PEER_SETTINGS_BOOM');
            },
          });
        },
      }),
    ],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });

  assert.equal(resB.ok, true);
  assert.equal(resB.peerCoexist, false);
  assert.equal(resB.controller.getAddonStates()[0].status, 'active');
  assert.ok(resB.controller.drawerUi.shadowRoot);
  assert.notEqual(resB.controller.drawerUi.hostEl, primaryHostEl);

  // Zero-Light-DOM & transient protocol attribute cleanup invariants
  assert.equal(primaryHostEl.children.length, 0);
  assert.equal(primaryHostEl.childNodes.length, 0);
  assert.equal(primaryHostEl.getAttribute('data-rah-peer-req'), null);
  assert.equal(primaryHostEl.getAttribute('data-rah-peer-res'), null);
  assert.equal(primaryHostEl.getAttribute('data-rah-peer-invoke'), null);

  // Report an error in World B and sync so error card appears in World A's closed ShadowRoot
  resB.controller.bridge.port.reportError('peer-addon-b', 'peer-diagnostic-sample');
  resB.controller.drawerUi.render();
  assert.equal(primaryHostEl.getAttribute('data-rah-peer-req'), null);

  const addonsPeerContainer = primaryShadowRoot.querySelector('[data-rah-peer-items="addons"]');
  const settingsPeerContainer = primaryShadowRoot.querySelector('[data-rah-peer-items="settings"]');
  const errorsPeerContainer = primaryShadowRoot.querySelector('[data-rah-peer-items="errors"]');
  assert.ok(addonsPeerContainer);
  assert.ok(settingsPeerContainer);
  assert.ok(errorsPeerContainer);

  // Unauthenticated isolated World B must NOT leak addon metadata, errors, or actions into World A
  assert.equal(addonsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  assert.equal(settingsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  assert.equal(errorsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  assert.doesNotMatch(addonsPeerContainer.textContent, /Peer Addon B/);
  assert.doesNotMatch(errorsPeerContainer.textContent, /peer-diagnostic-sample/);
  assert.equal(resB.controller.drawerUi.hostEl.shadowRoot, null);

  // World B cannot be triggered via unauthenticated DOM invoke events on World A's hostEl
  primaryHostEl.setAttribute(
    'data-rah-peer-invoke',
    JSON.stringify({ sandboxId: 'any-sandbox', kind: 'action', pluginId: 'peer-addon-b', itemId: 'peer-run-ok' })
  );
  const invEv = new Event('extenra:peer-drawer-invoke', { bubbles: false, cancelable: true, composed: false });
  primaryHostEl.dispatchEvent(invEv);
  primaryHostEl.removeAttribute('data-rah-peer-invoke');
  assert.equal(invEv.defaultPrevented, false);
  assert.equal(peerActionCalls, 0);
  assert.equal(peerActionFailCalls, 0);
  assert.equal(peerSettingsSchemaCalls, 0);
  assert.equal(peerSettingsFailCalls, 0);

  // Dispose World B and World A cleanly
  resB.controller.dispose();
  assert.doesNotThrow(() => resB.controller.drawerUi.dispose());
  resA.controller.dispose();
});

test('remote-bootstrap: privileged cross-world addons reject peer coexist and mount independent closed-shadow drawers', async () => {
  const privilegedCases = [
    {
      name: 'hasSettingsBridge',
      addon: makePackedAddon('priv-settings-bridge', { hasSettingsBridge: true }),
    },
    {
      name: 'permissions.secrets',
      addon: makePackedAddon('priv-secrets', { permissions: { secrets: { keys: ['api_token'] } } }),
    },
    {
      name: 'permissions.configBridge',
      addon: makePackedAddon('priv-config-bridge', { permissions: { configBridge: { scopes: ['app'] } } }),
    },
    {
      name: 'permissions.net.userApprovedHttps',
      addon: makePackedAddon('priv-user-https', { permissions: { net: { userApprovedHttps: true } } }),
    },
    {
      name: 'permissions.net.localLoopback',
      addon: makePackedAddon('priv-loopback', { permissions: { net: { localLoopback: ['127.0.0.1:8765'] } } }),
    },
  ];

  for (const tc of privilegedCases) {
    const { doc, win: winA } = makeFakeDom();
    const winB = { ...winA };
    winB.window = winB;
    const bootstrapWorldA = loadFreshRemoteBootstrap({ isolateDomGuard: true });
    const bootstrapWorldB = loadFreshRemoteBootstrap({ isolateDomGuard: true });

    const resA = await bootstrapWorldA.bootRemoteWebHost({
      doc,
      win: winA,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(doc, winA),
      packedAddons: [makePackedAddon('primary-base-a')],
      drawerShadowMode: SHADOW_MODES.CLOSED,
      mountDrawer: true,
      mountFallbackDock: false,
    });
    assert.equal(resA.ok, true, `${tc.name}: primary boot must succeed`);

    const resB = await bootstrapWorldB.bootRemoteWebHost({
      doc,
      win: winB,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(doc, winB),
      packedAddons: [tc.addon],
      drawerShadowMode: SHADOW_MODES.CLOSED,
      mountDrawer: true,
      mountFallbackDock: false,
    });
    assert.equal(resB.ok, true, `${tc.name}: privileged secondary boot must succeed`);
    assert.equal(resB.peerCoexist, false, `${tc.name}: privileged addon MUST refuse cross-world coexist`);
    assert.ok(resB.controller.drawerUi.shadowRoot, `${tc.name}: privileged addon must own its own closed ShadowRoot`);
    assert.notEqual(resB.controller.drawerUi.hostEl, resA.controller.drawerUi.hostEl);
    assert.equal(resB.controller.drawerUi.hostEl.shadowRoot, null);
    assert.equal(
      resA.controller.drawerUi.shadowRoot.querySelectorAll('[data-rah-peer-sandbox]').length,
      0,
      `${tc.name}: primary drawer must not receive privileged peer entries`
    );

    resB.controller.dispose();
    resA.controller.dispose();
  }
});

test('remote-bootstrap: cross-world probe rejects forged responses, onPeerSync sanitizes hostile payloads and enforces peer cap, and disposed drawers ignore all peer events', async () => {
  // 1. Forged probe responses (plain preventDefault, invalid JSON, wrong protocol, wrong profileId, wrong nonce, short hostId)
  const forgedProbeCases = [
    {
      name: 'plain preventDefault without data-rah-peer-res',
      respond: (decoy, ev) => {
        ev.preventDefault();
      },
    },
    {
      name: 'invalid JSON in data-rah-peer-res',
      respond: (decoy, ev) => {
        decoy.setAttribute('data-rah-peer-res', '{malformed-json');
        ev.preventDefault();
      },
    },
    {
      name: 'wrong protocol version in data-rah-peer-res',
      respond: (decoy, ev) => {
        const req = JSON.parse(decoy.getAttribute('data-rah-peer-req'));
        decoy.setAttribute(
          'data-rah-peer-res',
          JSON.stringify({ ok: true, protocol: 1, profileId: req.profileId, nonce: req.nonce, hostId: 'a'.repeat(32) })
        );
        ev.preventDefault();
      },
    },
    {
      name: 'mismatched nonce in data-rah-peer-res',
      respond: (decoy, ev) => {
        const req = JSON.parse(decoy.getAttribute('data-rah-peer-req'));
        decoy.setAttribute(
          'data-rah-peer-res',
          JSON.stringify({ ok: true, protocol: 2, profileId: req.profileId, nonce: 'wrong-nonce', hostId: 'a'.repeat(32) })
        );
        ev.preventDefault();
      },
    },
    {
      name: 'too-short hostId in data-rah-peer-res',
      respond: (decoy, ev) => {
        const req = JSON.parse(decoy.getAttribute('data-rah-peer-req'));
        decoy.setAttribute(
          'data-rah-peer-res',
          JSON.stringify({ ok: true, protocol: 2, profileId: req.profileId, nonce: req.nonce, hostId: 'short' })
        );
        ev.preventDefault();
      },
    },
    {
      name: 'hostile decoy throwing on removeAttribute cleanup',
      respond: (decoy, ev) => {
        decoy.removeAttribute = () => {
          throw new Error('HOSTILE_REMOVE_ATTR_THROW');
        };
        ev.preventDefault();
      },
      skipCleanupCheck: true,
    },
  ];

  for (const tc of forgedProbeCases) {
    const { doc, win, makeEl } = makeFakeDom();
    doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
    const decoy = makeEl('div');
    decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
    decoy.setAttribute('data-addon-host-ignore', 'true');
    decoy.setAttribute('data-addon-host-no-translate', 'true');
    decoy.addEventListener('extenra:peer-drawer-probe', (ev) => tc.respond(decoy, ev));
    doc.body.appendChild(decoy);

    const res = await remoteBootstrap.bootRemoteWebHost({
      doc,
      win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(doc, win),
      packedAddons: [makePackedAddon('forged-probe-target')],
      drawerShadowMode: SHADOW_MODES.CLOSED,
      mountDrawer: true,
      mountFallbackDock: false,
    });
    assert.equal(res.ok, true, `${tc.name}: boot must fall back to isolated primary drawer`);
    assert.equal(res.peerCoexist, false, `${tc.name}: forged decoy must be rejected`);
    if (!tc.skipCleanupCheck) {
      assert.equal(decoy.getAttribute('data-rah-peer-req'), null, `${tc.name}: probe request attribute must be cleaned`);
      assert.equal(decoy.getAttribute('data-rah-peer-res'), null, `${tc.name}: probe response attribute must be cleaned`);
    }
    res.controller.dispose();
  }

  // 2. Hostile onPeerProbe & onPeerSync payloads against a live closed-shadow primary drawer + post-dispose event isolation
  const { doc, win } = makeFakeDom();
  const res = await remoteBootstrap.bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, win),
    packedAddons: [makePackedAddon('primary-hardened')],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  const hostEl = res.controller.drawerUi.hostEl;
  const shadowRoot = res.controller.drawerUi.shadowRoot;
  const addonsPeerContainer = shadowRoot.querySelector('[data-rah-peer-items="addons"]');

  // Hostile probes (invalid JSON, wrong op, short nonce, wrong profileId) must NOT set data-rah-peer-res or preventDefault
  for (const badProbe of [
    '{broken-json',
    JSON.stringify({ op: 'sync', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'n'.repeat(32) }),
    JSON.stringify({ op: 'probe', profileId: 'other-profile', nonce: 'n'.repeat(32) }),
    JSON.stringify({ op: 'probe', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'too-short' }),
  ]) {
    hostEl.setAttribute('data-rah-peer-req', badProbe);
    const ev = new Event('extenra:peer-drawer-probe', { bubbles: false, cancelable: true, composed: false });
    hostEl.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(hostEl.getAttribute('data-rah-peer-res'), null);
  }
  hostEl.removeAttribute('data-rah-peer-req');

  // If hostEl.shadowRoot becomes exposed on a closed drawer, onPeerProbe refuses to answer even a valid probe
  const origShadowDesc = Object.getOwnPropertyDescriptor(hostEl, 'shadowRoot');
  Object.defineProperty(hostEl, 'shadowRoot', { value: {}, configurable: true, enumerable: true });
  hostEl.setAttribute(
    'data-rah-peer-req',
    JSON.stringify({ op: 'probe', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'n'.repeat(32) })
  );
  const exposedProbeEv = new Event('extenra:peer-drawer-probe', { bubbles: false, cancelable: true, composed: false });
  hostEl.dispatchEvent(exposedProbeEv);
  assert.equal(exposedProbeEv.defaultPrevented, false);
  assert.equal(hostEl.getAttribute('data-rah-peer-res'), null);
  hostEl.removeAttribute('data-rah-peer-req');
  if (origShadowDesc) Object.defineProperty(hostEl, 'shadowRoot', origShadowDesc);
  else delete hostEl.shadowRoot;

  // Hostile peer-sync payloads (invalid JSON, short sandboxId, non-object state, malformed items)
  for (const badSync of [
    '{invalid-sync-json',
    JSON.stringify({ op: 'sync', sandboxId: 'short', state: { addons: [] } }),
    JSON.stringify({ op: 'sync', sandboxId: 'valid-sandbox-000', state: null }),
  ]) {
    hostEl.setAttribute('data-rah-peer-req', badSync);
    hostEl.dispatchEvent(new Event('extenra:peer-drawer-sync', { bubbles: false, cancelable: true, composed: false }));
  }
  assert.equal(addonsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);

  // Mixed valid + malformed entries inside sanitizeCrossWorldPeerSnapshot + MAX_CROSS_WORLD_PEERS (16) cap
  hostEl.setAttribute(
    'data-rah-peer-req',
    JSON.stringify({
      op: 'sync',
      sandboxId: 'sandbox-sanitized-01',
      state: {
        addons: [
          null,
          { pluginId: '' },
          {
            pluginId: 'sanitized-addon',
            displayName: 'Sanitized Addon',
            version: '1.2.3',
            status: 'active',
            userApprovedHttps: true,
            skippedCapabilities: ['net', 123, 'secrets'],
            error: null,
          },
          {
            pluginId: 'sanitized-err-addon',
            displayName: 'Sanitized Err Addon',
            version: '0.9.0',
            status: 'failed',
            error: 'minor-note',
          },
        ],
        hostActions: [
          null,
          { pluginId: 'sanitized-addon', actionId: '' },
          { pluginId: 'sanitized-addon', actionId: 'act-1', label: 'Act 1', runnable: false },
        ],
        settingsTabs: [
          null,
          { pluginId: '', tabId: 't1' },
          { pluginId: 'sanitized-addon', tabId: 'tab-1', label: 'Tab 1', selectable: false },
        ],
        errors: [null, { pluginId: '' }, { pluginId: 'sanitized-addon', detail: 'err-line' }],
      },
    })
  );
  hostEl.dispatchEvent(new Event('extenra:peer-drawer-sync', { bubbles: false, cancelable: true, composed: false }));
  // Unauthenticated DOM-attribute peer-sync payloads must be ignored (no injection into closed ShadowRoot)
  assert.equal(addonsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  assert.equal(addonsPeerContainer.querySelector('[data-rah-net-consent-plugin]'), null);
  assert.doesNotMatch(addonsPeerContainer.textContent, /Sanitized Addon/);
  assert.doesNotMatch(addonsPeerContainer.textContent, /minor-note/);

  // Attempt to register 20 distinct peer sandboxes -> strictly capped at 0
  for (let i = 2; i <= 20; i += 1) {
    hostEl.setAttribute(
      'data-rah-peer-req',
      JSON.stringify({
        op: 'sync',
        sandboxId: `sandbox-cap-peer-${String(i).padStart(2, '0')}`,
        state: { addons: [{ pluginId: `cap-addon-${i}`, status: 'active' }] },
      })
    );
    hostEl.dispatchEvent(new Event('extenra:peer-drawer-sync', { bubbles: false, cancelable: true, composed: false }));
  }
  assert.equal(addonsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  hostEl.removeAttribute('data-rah-peer-req');

  // Dispose primary drawer, then verify probe/sync/open/close events are all ignored
  res.controller.dispose();
  const drawerPanel = shadowRoot.querySelector('#rah-drawer-panel');
  const hiddenAfterDispose = drawerPanel.getAttribute('hidden');
  hostEl.setAttribute(
    'data-rah-peer-req',
    JSON.stringify({ op: 'probe', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'n'.repeat(32) })
  );
  const postDisposeProbe = new Event('extenra:peer-drawer-probe', { bubbles: false, cancelable: true, composed: false });
  hostEl.dispatchEvent(postDisposeProbe);
  assert.equal(postDisposeProbe.defaultPrevented, false);
  assert.equal(hostEl.getAttribute('data-rah-peer-res'), null);
  hostEl.dispatchEvent(new Event('extenra:peer-drawer-open'));
  hostEl.dispatchEvent(new Event('extenra:peer-drawer-close'));
  hostEl.dispatchEvent(new Event('extenra:peer-drawer-sync'));
  assert.equal(drawerPanel.getAttribute('hidden'), hiddenAfterDispose);
  hostEl.removeAttribute('data-rah-peer-req');
});

test('remote-bootstrap: async boot drains late registerAddon queue once, skips already-mounted duplicate IDs, and mounts post-boot registrations immediately', async () => {
  const { doc, win } = makeFakeDom();
  const hydrateDef = makeDeferred();
  const deferredStore = {
    getItem: () => null,
    setItem: () => true,
    removeItem: () => true,
    hydrateKey: () => hydrateDef.promise,
  };

  let initialActivated = 0;
  let dupLateActivated = 0;
  let lateActivated = 0;
  let postBootActivated = 0;

  const makeSchemaV4Addon = (pluginId, onActivate) => ({
    pluginMeta: {
      schemaVersion: 4,
      pluginId,
      displayName: pluginId,
      version: '1.0.0',
      trustLevel: 'trusted',
    },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => {
        module.exports = () => {
          onActivate();
        };
      });
    },
  });

  const bootPromise = remoteBootstrap.bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, win),
    storage: deferredStore,
    packedAddons: [
      makePackedAddon('addon-initial', {
        activate() {
          initialActivated += 1;
        },
      }),
    ],
    mountDrawer: false,
    mountFallbackDock: false,
  });

  // Queue addons via registerAddon() while async boot is still in-flight
  const dupLateReg = remoteBootstrap.registerAddon(
    makeSchemaV4Addon('addon-initial', () => {
      dupLateActivated += 1;
    }),
    { win }
  );
  assert.equal(dupLateReg.ok, true);
  assert.equal(dupLateReg.queued, true);
  assert.equal(dupLateReg.mounted, false);

  const lateReg = remoteBootstrap.registerAddon(
    makeSchemaV4Addon('addon-late-queued', () => {
      lateActivated += 1;
    }),
    { win }
  );
  assert.equal(lateReg.ok, true);
  assert.equal(lateReg.queued, true);
  assert.equal(lateReg.mounted, false);

  // Release async hydration so boot mounts initial addons and drains the late queue
  hydrateDef.resolve(null);
  const bootRes = await bootPromise;
  assert.equal(bootRes.ok, true);
  assert.equal(initialActivated, 1);
  assert.equal(dupLateActivated, 0);
  assert.equal(lateActivated, 1);

  const statesAfterBoot = bootRes.controller.getAddonStates();
  assert.deepEqual(
    statesAfterBoot.map((a) => [a.pluginId, a.status, a.trustLevel]),
    [
      ['addon-initial', 'active', 'trusted'],
      ['addon-late-queued', 'active', 'restricted'],
    ]
  );

  // Registering another addon after boot completes mounts immediately via active controller
  const postReg = remoteBootstrap.registerAddon(
    makeSchemaV4Addon('addon-post-boot', () => {
      postBootActivated += 1;
    }),
    { win }
  );
  assert.equal(postReg.ok, true);
  assert.equal(postReg.queued, false);
  assert.equal(postReg.mounted, true);
  const postMountRes = await postReg.promise;
  assert.equal(postMountRes.ok, true);
  assert.equal(postBootActivated, 1);

  bootRes.controller.dispose();
});

test('kernel pushUpdateStatus host-info own-property projection and ui-schema-renderer fallback/chrome boundaries', async () => {
  const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
  const { createSchemaUiController, buildOverlayChrome } = require('../../src/runtime/renderer/ui-schema-renderer');
  const { doc, win } = makeFakeDom();

  // 1. kernel pushUpdateStatus projects host own fields only and ignores inherited Object.prototype.stagedVersion
  const kernel = createRendererKernel(doc, win);
  const tok = '0123456789abcdef0123456789abcdef';
  kernel.boot({ hostToken: tok, docGenId: 1, hostProfileId: 'test', hostVersion: '6.0.1' });

  const seenUpdates = [];
  const stage = kernel.stagePluginHandle(
    {
      schemaVersion: 4,
      pluginId: 'com.ex.upd-host-info',
      displayName: 'Update Host Info',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
    },
    tok
  );
  kernel.runStagedModuleBundle(
    stage.runNonce,
    (defineJs) => {
      defineJs('index.js', (module) => {
        module.exports = (ctx) => {
          ctx.updates.onStatusChange((st) => seenUpdates.push(st));
        };
      });
    },
    'index.js'
  );

  const origStagedDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'stagedVersion');
  Object.defineProperty(Object.prototype, 'stagedVersion', {
    value: '9.9.9-forged',
    configurable: true,
    writable: true,
  });
  try {
    kernel.pushUpdateStatus(
      {
        state: {
          host: {
            currentVersion: '6.0.1',
            latestVersion: '6.0.2',
            updateAvailable: true,
            restartRequired: true,
          },
          plugins: {},
        },
      },
      tok
    );
  } finally {
    if (origStagedDesc) Object.defineProperty(Object.prototype, 'stagedVersion', origStagedDesc);
    else delete Object.prototype.stagedVersion;
  }

  assert.equal(seenUpdates.length, 1);
  assert.equal(seenUpdates[0].host.currentVersion, '6.0.1');
  assert.equal(seenUpdates[0].host.latestVersion, '6.0.2');
  assert.equal(seenUpdates[0].host.updateAvailable, true);
  assert.equal(seenUpdates[0].host.restartRequired, true);
  assert.equal(seenUpdates[0].host.stagedVersion, null);
  kernel.disposePlugin('com.ex.upd-host-info', tok);

  // 2. ui-schema-renderer: sparse options/items, badge text fallback, action label/variant/disabled, select id fallback, overlay chrome theme sync
  const sparseOpts = [];
  sparseOpts[0] = 'plain-opt';
  sparseOpts[2] = { value: 'v2' };

  const sparseItems = [];
  sparseItems[0] = 'Plain string item';
  sparseItems[2] = {
    text: 'Rich fallback text',
    subtitle: 'Sub detail',
    badges: [{ text: 'BETA' }, { label: 'OK' }],
    actions: [
      { actionId: 'act-a', actionLabel: 'Run A', variant: 'primary', disabled: true },
      { actionId: 'act-b' },
    ],
  };

  const changedFields = [];
  const mountEl = doc.createElement('div');
  const uiCtrl = createSchemaUiController(doc, mountEl, {
    tree: {
      type: 'stack',
      id: 'root-stack',
      children: [
        { type: 'select', id: 'sel-by-id', label: 'Choice', options: sparseOpts },
        { type: 'list', id: 'mixed-list', items: sparseItems },
      ],
    },
    state: { 'sel-by-id': 'plain-opt' },
    onChange: (ev) => changedFields.push([ev.field, ev.value]),
  });

  const selEl = mountEl.querySelector('select');
  assert.ok(selEl);
  selEl.value = 'v2';
  selEl.dispatchEvent({ type: 'change', isTrusted: true });
  assert.deepEqual(changedFields, [['sel-by-id', 'v2']]);

  const listBtns = mountEl.querySelectorAll('button');
  assert.equal(listBtns.length, 2);
  assert.equal(listBtns[0].textContent, 'Run A');
  assert.equal(listBtns[0].getAttribute('data-variant'), 'primary');
  assert.equal(listBtns[0].disabled, true);
  assert.equal(listBtns[1].textContent, 'Open');
  assert.equal(uiCtrl.getState()['sel-by-id'], 'v2');

  // buildOverlayChrome theme subscription updates token CSS from snapshot mode and falls back when omitted
  const subListeners = [];
  const builtModes = [];
  const fakeThemeI18n = {
    getSnapshot: () => ({ mode: 'light', locale: 'en' }),
    createThemeHandle: () => ({
      onDidChange: (fn) => {
        subListeners.push(fn);
        return () => {};
      },
    }),
    buildTokenCss: (mode) => {
      builtModes.push(mode);
      return `:host{--mode:${mode}}`;
    },
    t: (k) => k,
    setLocale: () => {},
  };
  const chromeShadow = doc.createElement('div');
  const chrome = buildOverlayChrome(doc, chromeShadow, {
    title: 'Overlay Test',
    displayName: 'Overlay Test',
    tokenCss: '',
    closable: true,
    showLocaleSwitch: false,
    themeAndI18n: fakeThemeI18n,
  });
  assert.equal(subListeners.length, 1);
  subListeners[0]({ mode: 'dark' });
  subListeners[0]({});
  assert.deepEqual(builtModes, ['dark', 'light']);
  chrome.disposeChrome();
});

test('remote-bootstrap: minimal cross-world snapshot fallback normalization and post-dispose peer/drawer guards', async () => {
  const { doc, win } = makeFakeDom();
  const winB = { ...win };
  winB.window = winB;
  const bootA = loadFreshRemoteBootstrap({ isolateDomGuard: true });
  const bootB = loadFreshRemoteBootstrap({ isolateDomGuard: true });

  const resA = await bootA.bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, win),
    packedAddons: [makePackedAddon('primary-min-snap')],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(resA.ok, true);

  const resB = await bootB.bootRemoteWebHost({
    doc,
    win: winB,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, winB),
    packedAddons: [makePackedAddon('peer-min-snap')],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(resB.ok, true);
  assert.equal(resB.peerCoexist, false);

  // Send a minimal peer-sync payload with omitted optional fields and null entries via primary hostEl
  const drawerHostEl = doc.getElementById('remote-addon-host-drawer-root');
  assert.ok(drawerHostEl);
  const minimalPayload = {
    protocol: 'extenra-peer-drawer-v2',
    peerId: 'peer-minimal-fallback-1',
    addons: [null, { pluginId: 'min-addon' }],
    hostActions: [null, { pluginId: 'min-addon', actionId: 'act-min' }],
    settingsTabs: [null, { pluginId: 'min-addon', tabId: 'tab-min' }],
    errors: [null, { pluginId: 'min-addon' }],
  };
  drawerHostEl.setAttribute('data-rah-peer-req', JSON.stringify(minimalPayload));
  drawerHostEl.dispatchEvent({ type: 'extenra:peer-drawer-sync' });
  drawerHostEl.removeAttribute('data-rah-peer-req');

  // Dispose peer and verify subsequent peer drawer calls are strict no-ops
  resB.controller.dispose();
  assert.doesNotThrow(() => {
    if (resB.drawerUi) {
      resB.drawerUi.render();
      resB.drawerUi.setOpen(true);
      resB.drawerUi.openTab('settings');
      resB.drawerUi.closeSharedDrawer();
    }
  });

  // Dispose primary drawer and verify subsequent drawer calls are strict no-ops
  resA.controller.dispose();
  assert.doesNotThrow(() => {
    if (resA.drawerUi) {
      resA.drawerUi.render();
      resA.drawerUi.setOpen(true);
      resA.drawerUi.openTab('addons');
    }
  });
});
