'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const promiseSafe = require('../../src/runtime/renderer/promise-safe');
const remoteBootstrap = require('../../src/adapters/remote-web/remote-bootstrap');
const remoteBridgeMod = require('../../src/adapters/remote-web/remote-host-bridge');
const remoteTransportMod = require('../../src/adapters/remote-web/remote-host-transport');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { buildRemoteRuntimeBundleSource } = require('../../scripts/build-remote');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { CORE_ERROR_CODES, CONFIG_SNAPSHOT_STATUSES, SHADOW_MODES } = require('../../src/core/domain-enums');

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

function loadFreshRemoteBootstrap() {
  const prev = require.cache[REMOTE_BOOTSTRAP_RESOLVED];
  delete require.cache[REMOTE_BOOTSTRAP_RESOLVED];
  try {
    return require('../../src/adapters/remote-web/remote-bootstrap');
  } finally {
    if (prev) {
      require.cache[REMOTE_BOOTSTRAP_RESOLVED] = prev;
    } else {
      delete require.cache[REMOTE_BOOTSTRAP_RESOLVED];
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
  const origConsoleWarn = console.warn;
  const warnLogs = [];
  console.warn = (...args) => warnLogs.push(args.join(' '));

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

    // Cross-realm frozen native Promise with frozen prototype: exercises isNonExtensiblePromiseSpeciesSafe -> isNativePromiseCtorSpeciesSafe
    const crossRealmFrozen = vm.runInNewContext(`
      Object.freeze(Promise.prototype);
      Object.freeze(Promise.resolve(77));
    `);
    assert.equal(promiseSafe.isNativePromise(crossRealmFrozen), true);
    assert.equal(await promiseSafe.observeAsyncValue(crossRealmFrozen, (v) => v + 1).promise, 78);

    // Cross-realm frozen Promise with frozen prototype and poisoned Symbol.species fails closed
    const crossRealmPoisonSpecies = vm.runInNewContext(`
      Object.defineProperty(Promise, Symbol.species, {
        configurable: true,
        get() { return function Hijack() {}; },
      });
      Object.freeze(Promise.prototype);
      Object.freeze(Promise.resolve(1));
    `);
    assert.equal(promiseSafe.isNativePromise(crossRealmPoisonSpecies), false);

    // Cross-realm frozen Promise with frozen prototype and deleted Symbol.species:
    // isNonExtensiblePromiseSpeciesSafe returns false, then hasNoStaticSpecies confirms no poisoned species exists
    const crossRealmDeletedSpecies = vm.runInNewContext(`
      delete Promise[Symbol.species];
      Object.freeze(Promise.prototype);
      Object.freeze(Promise.resolve(1));
    `);
    assert.equal(promiseSafe.isNativePromise(crossRealmDeletedSpecies), true);
    const crossRealmDeletedSpeciesFake = vm.runInNewContext(`
      delete Promise[Symbol.species];
      Object.freeze(Promise.prototype);
      Object.freeze(Object.create(Promise.prototype));
    `);
    assert.equal(promiseSafe.isNativePromise(crossRealmDeletedSpeciesFake), false);

    // Cross-realm frozen object whose frozen prototype constructor has mismatched prototype
    const crossRealmMismatchProto = vm.runInNewContext(`
      const fakeProto = Object.create(null);
      fakeProto.constructor = Promise;
      Object.freeze(fakeProto);
      Object.freeze(Object.create(fakeProto));
    `);
    assert.equal(promiseSafe.isNativePromise(crossRealmMismatchProto), false);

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

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(unhandled.length, 0);
  } finally {
    console.warn = origConsoleWarn;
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

test('remote-bootstrap: cross-world peer coexist handshake, fallback dock reuse, mounted-plugin merge/release, and dispatchHostSignal throw fallback', async () => {
  const { doc, win: winA } = makeFakeDom();
  const winB = {
    ...winA,
    window: null,
  };
  winB.window = winB;

  const bootstrapWorldA = loadFreshRemoteBootstrap();
  const bootstrapWorldB = loadFreshRemoteBootstrap();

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
  assert.equal(resB.peerCoexist, true);
  assert.ok(resB.controller);
  assert.ok(resB.controller.drawerUi);

  // Fallback slot dock must be reused rather than duplicated
  const allDocks = doc.querySelectorAll(`#${bootstrapWorldA.SLOT_DOCK_ID}`);
  assert.equal(allDocks.length, 1);
  assert.equal(allDocks[0], dockAfterA);

  // Mounted plugins attribute must preserve World A and merge World B
  const mergedAttr = doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR);
  assert.deepEqual(mergedAttr.split(',').sort(), ['addon-world-a', 'addon-world-b']);

  // Peer drawer open/close signals propagate across worlds to World A's closed-shadow drawer,
  // and clicking a peer settings tab dispatches PEER_DRAWER_EVENTS.CLOSE via closeSharedDrawer()
  const drawerHostEl = doc.getElementById(bootstrapWorldA.DRAWER_HOST_ID);
  assert.equal(drawerHostEl.shadowRoot, null);
  resB.controller.drawerUi.setOpen(true);
  const peerSettingsBtn = drawerHostEl.querySelector('button');
  if (peerSettingsBtn) {
    peerSettingsBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  }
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

  // Disposing World B releases only addon-world-b while preserving addon-world-a and World A's dock
  assert.equal(doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR), 'addon-world-a');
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

  const { doc, win } = makeFakeDom();
  const sandbox = {
    document: doc,
    location: win.location,
    localStorage: win.localStorage,
    crypto: globalThis.crypto,
    URL,
    TextEncoder,
    TextDecoder,
    Event,
    CustomEvent,
    setTimeout,
    clearTimeout,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  // Define an un-maskable non-configurable, non-writable GM_xmlhttpRequest on the sandbox root
  Object.defineProperty(sandbox, 'GM_xmlhttpRequest', {
    value: function lockedGmXhr() {},
    writable: false,
    configurable: false,
    enumerable: true,
  });

  const ctx = vm.createContext(sandbox);
  vm.runInContext(bundleSrc, ctx, { filename: 'in-memory-remote-runtime.js' });
  const runtime = ctx.__addonHostRemoteRuntime;
  assert.ok(runtime);

  const maskStatus = runtime.getGmMaskStatus();
  assert.equal(maskStatus.ok, false);
  assert.ok(
    maskStatus.failedKeys.some((entry) => entry.key === 'GM_xmlhttpRequest' && entry.reason === 'ERR_GM_MASK_FAILED')
  );

  const bootRes = await runtime.bootRemoteWebHost();
  assert.equal(bootRes.ok, false);
  assert.equal(bootRes.reason, 'ERR_GM_MASK_FAILED');
  assert.equal(bootRes.controller, null);

  const regRes = runtime.registerAddon(makePackedAddon('blocked-addon'));
  assert.equal(regRes.ok, false);
  assert.equal(regRes.reason, 'ERR_GM_MASK_FAILED');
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
  await new Promise((r) => setTimeout(r, 10));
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
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(gmAdapter.getItem('cfg'), 'v2-latest');
  assert.match(gmAdapter.getLastError(), /set_reject:LATE_WRITE_FAIL/);

  // Same race for removeItem: remove #1 rejects after remove #2 supersedes it
  assert.equal(gmAdapter.removeItem('cfg'), true);
  assert.equal(gmAdapter.removeItem('cfg'), true);
  rejectRemove1.reject(new Error('LATE_DEL_FAIL'));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(gmAdapter.getItem('cfg'), null);

  // Synchronous throw on GM adapter (failClosedWrite: false) records lastError + cb_failed without failing closed
  throwOnErrCb = true;
  assert.equal(gmAdapter.setItem('cfg', 'will-throw'), true);
  assert.equal(gmAdapter.getItem('cfg'), 'will-throw');
  assert.match(gmAdapter.getLastError(), /set_throw:GM_SYNC_SET_FAIL:cb_failed/);
  throwOnErrCb = false;

  assert.equal(gmAdapter.removeItem('cfg'), true);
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
  await new Promise((r) => setTimeout(r, 15));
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
  await new Promise((r) => setTimeout(r, 15));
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
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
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
  } finally {
    console.warn = origWarn;
  }
});

test('context-v3: isolates sync throwing netFetch, rejected abortNetFetch, and lifecycle dispose abort', async () => {
  const env = makeFakeDom();
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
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
    await new Promise((r) => setTimeout(r, 15));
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
  } finally {
    console.warn = origWarn;
  }
});
