'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const promiseSafe = require('../../src/runtime/renderer/promise-safe');
const {
  HOST_LOCALE_STORAGE_KEY,
  normalizeHostLocale,
  buildTokenCss,
  createThemeAndI18n,
} = require('../../src/runtime/renderer/theme-i18n');
const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');
const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');
const {
  validateSafeCssText,
  scopeCssToOwner,
  createStyleManager,
} = require('../../src/runtime/renderer/style-manager');
const {
  createSchemaUiController,
  createHeaderLocaleSwitch,
  buildOverlayChrome,
} = require('../../src/runtime/renderer/ui-schema-renderer');
const {
  SECTION_STYLE_ATTR,
  SECTION_GROUP_ATTR,
  SECTION_BTN_ATTR,
  createSectionActionRegistry,
} = require('../../src/runtime/renderer/section-action-registry');
const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
const {
  createRendererKernel,
  isSafeGridMergeSelector,
  buildUiGridMergeCss,
  applyUiGridMerges,
} = require('../../src/runtime/renderer/kernel');
const {
  NAV_ATTR,
  PLUGIN_NAV_ATTR,
  PANE_ATTR,
  PLUGIN_PANE_ATTR,
  LANG_STORAGE_KEY,
  createHostSettingsUi,
} = require('../../src/runtime/renderer/host-settings-ui');
const { createSlotManager } = require('../../src/runtime/renderer/slot-manager');
const { createRegionObserver } = require('../../src/runtime/renderer/region-observer');
const { createServiceBus } = require('../../src/runtime/renderer/service-bus');
const { createEventBus } = require('../../src/runtime/renderer/event-bus');
const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');

function matchSingleSelector(el, sel) {
  if (!el || el.nodeType !== 1 || !sel) return false;
  const s = String(sel).trim();
  if (!s) return false;
  // Tag + attribute: e.g. style[data-x="1"] or div[data-x]
  const tagAttr = /^([a-zA-Z0-9_-]+)?\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s);
  if (tagAttr) {
    if (tagAttr[1] && String(el.tagName || '').toLowerCase() !== tagAttr[1].toLowerCase()) {
      return false;
    }
    const v = typeof el.getAttribute === 'function' ? el.getAttribute(tagAttr[2]) : null;
    return v !== null && (tagAttr[3] === undefined || v === tagAttr[3]);
  }
  if (s.startsWith('.')) {
    return String(el.className || '').split(/\s+/).includes(s.slice(1));
  }
  if (s.startsWith('#')) {
    return el.getAttribute && el.getAttribute('id') === s.slice(1);
  }
  return String(el.tagName || '').toLowerCase() === s.toLowerCase();
}

function createFullMockDom({ withShadow = true, withStyleMethods = true } = {}) {
  const docRef = { current: null };
  const shadowRoots = new WeakMap();

  function makeStyle() {
    const st = {};
    if (withStyleMethods) {
      st.setProperty = (prop, value) => {
        const camel = prop.replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
        st[camel] = value;
        st[prop] = value;
      };
      st.removeProperty = (prop) => {
        const camel = prop.replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
        delete st[camel];
        delete st[prop];
      };
    }
    return st;
  }

  function makeTextNode(text, { includeNodeValue = true } = {}) {
    const node = {
      nodeType: 3,
      parentNode: null,
      get parentElement() {
        return node.parentNode && node.parentNode.nodeType === 1 ? node.parentNode : null;
      },
      textContent: String(text === undefined || text === null ? '' : text),
    };
    if (includeNodeValue) {
      Object.defineProperty(node, 'nodeValue', {
        enumerable: true,
        configurable: true,
        get() {
          return node.textContent;
        },
        set(v) {
          node.textContent = String(v === undefined || v === null ? '' : v);
        },
      });
    }
    return node;
  }

  function makeEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const childNodes = [];
    let textVal = '';
    let rect = { left: 100, top: 100, width: 120, height: 32, right: 220, bottom: 132 };
    let shadowRootRef = null;

    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      type: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      isConnected: true,
      style: makeStyle(),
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
      get firstElementChild() {
        return childNodes.find((c) => c && c.nodeType === 1) || null;
      },
      get nextSibling() {
        if (!el.parentNode || !Array.isArray(el.parentNode.childNodes)) return null;
        const idx = el.parentNode.childNodes.indexOf(el);
        return idx >= 0 && idx + 1 < el.parentNode.childNodes.length ? el.parentNode.childNodes[idx + 1] : null;
      },
      get shadowRoot() {
        return shadowRootRef;
      },
      get textContent() {
        if (childNodes.length === 0) return textVal;
        return textVal + childNodes.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        textVal = String(v === undefined || v === null ? '' : v);
        childNodes.length = 0;
      },
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
        if (k === 'class') el.className = String(v);
        if (k === 'hidden') el.hidden = true;
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        attrs.delete(String(k));
        if (k === 'hidden') el.hidden = false;
      },
      appendChild(c) {
        if (!c) return c;
        if (c.parentNode && c.parentNode.removeChild) c.parentNode.removeChild(c);
        c.parentNode = el;
        childNodes.push(c);
        return c;
      },
      insertBefore(c, ref) {
        if (!c) return c;
        if (c.parentNode && c.parentNode.removeChild) c.parentNode.removeChild(c);
        c.parentNode = el;
        const i = ref ? childNodes.indexOf(ref) : -1;
        if (i === -1) childNodes.push(c);
        else childNodes.splice(i, 0, c);
        return c;
      },
      removeChild(c) {
        const i = childNodes.indexOf(c);
        if (i !== -1) {
          childNodes.splice(i, 1);
          c.parentNode = null;
        }
        return c;
      },
      remove() {
        if (el.parentNode && el.parentNode.removeChild) el.parentNode.removeChild(el);
      },
      contains(target) {
        if (target === el) return true;
        return childNodes.some((c) => c === target || (c && c.contains && c.contains(target)));
      },
      matches(sel) {
        const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
        return parts.some((p) => matchSingleSelector(el, p));
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (cur.nodeType === 1 && cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      getRootNode() {
        let cur = el;
        while (cur.parentNode) cur = cur.parentNode;
        return cur.nodeType === 11 ? cur : docRef.current;
      },
      cloneNode(deep = false) {
        const copy = makeEl(el.tagName);
        copy.className = el.className;
        for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
        if (childNodes.length === 0 && textVal) {
          copy.textContent = textVal;
        } else if (deep) {
          for (const ch of childNodes) {
            if (ch.nodeType === 3) {
              copy.appendChild(makeTextNode(ch.textContent, { includeNodeValue: 'nodeValue' in ch }));
            } else if (ch.cloneNode) {
              copy.appendChild(ch.cloneNode(true));
            }
          }
        }
        return copy;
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
      focus() {
        if (docRef.current) docRef.current.activeElement = el;
      },
      select() {},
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
      setMockRect(r) {
        rect = { ...rect, ...r };
      },
      getBoundingClientRect() {
        return { ...rect };
      },
      querySelectorAll(sel) {
        const out = [];
        const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
        const walk = (node) => {
          for (const c of node.childNodes || []) {
            if (c && c.nodeType === 1 && parts.some((p) => matchSingleSelector(c, p))) {
              out.push(c);
            }
            if (c && c.childNodes) walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
    };

    if (withShadow) {
      el.attachShadow = ({ mode = 'open' } = {}) => {
        const sr = makeEl('shadow-root');
        sr.nodeType = 11;
        sr.mode = mode;
        sr.host = el;
        sr.activeElement = null;
        shadowRootRef = mode === 'open' ? sr : null;
        shadowRoots.set(el, sr);
        return sr;
      };
    }

    return el;
  }

  const html = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  html.appendChild(head);
  html.appendChild(body);
  const docListeners = new Map();
  const doc = {
    documentElement: html,
    head,
    body,
    activeElement: null,
    readyState: 'complete',
    createElement: makeEl,
    createTextNode: makeTextNode,
    _getShadowRoot: (el) => shadowRoots.get(el) || null,
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev && ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
  };
  docRef.current = doc;

  const winListeners = new Map();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    crypto: globalThis.crypto,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      const set = winListeners.get(ev && ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
  };

  return { doc, win, html, head, body, makeEl, makeTextNode, docListeners, winListeners };
}

// ============================================================================
// 1. promise-safe.js
// ============================================================================
test('TC-COV95-R01: promise-safe non-extensible species safety, hardened finally, attachNativePromiseHandlers, observeAsyncValue, safeResolveAndThen', async () => {
  // pinSafePromiseConstructor on frozen promises (unpoisoned, own undefined, poisoned own ctor, poisoned species)
  const frozenClean = Object.freeze(Promise.resolve(1));
  assert.doesNotThrow(() => promiseSafe.pinSafePromiseConstructor(frozenClean));

  const pOwnUndef = Promise.resolve(2);
  Object.defineProperty(pOwnUndef, 'constructor', { value: undefined, writable: false, configurable: false });
  Object.freeze(pOwnUndef);
  assert.doesNotThrow(() => promiseSafe.pinSafePromiseConstructor(pOwnUndef));

  const pPoisoned = Promise.resolve(3);
  Object.defineProperty(pPoisoned, 'constructor', { value: function Evil() {}, writable: false, configurable: false });
  Object.freeze(pPoisoned);
  assert.throws(() => promiseSafe.pinSafePromiseConstructor(pPoisoned, 'ERR_CUSTOM_UNSAFE'), /ERR_CUSTOM_UNSAFE/);

  // Temporarily tamper Promise[Symbol.species] to verify fail-closed non-extensible check
  const origSpeciesDesc = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
  try {
    Object.defineProperty(Promise, Symbol.species, {
      configurable: true,
      get() {
        return function FakeSpecies() {};
      },
    });
    const frozenUnderTamper = Object.freeze(Promise.resolve(4));
    assert.throws(() => promiseSafe.pinSafePromiseConstructor(frozenUnderTamper), /ERR_SERVICE_PROMISE_UNSAFE/);
  } finally {
    Object.defineProperty(Promise, Symbol.species, origSpeciesDesc);
  }

  // hardenReturnedPromise: .finally(nonFunction), .finally(sync/async/throw) on BOTH resolved & rejected
  const hRes = promiseSafe.makeResolvedPromise(Promise.resolve({ ok: true }));
  assert.deepEqual(await hRes.finally('not-a-fn'), { ok: true });
  assert.deepEqual(await hRes.finally(() => Promise.resolve('ignored')), { ok: true });
  assert.deepEqual(await hRes.finally(() => 'sync-ignored'), { ok: true });
  await assert.rejects(() => hRes.finally(() => { throw new Error('FIN_RES_THROW'); }), /FIN_RES_THROW/);
  await assert.rejects(() => hRes.finally(() => Promise.reject(new Error('FIN_RES_ASYNC_ERR'))), /FIN_RES_ASYNC_ERR/);

  const hRej = promiseSafe.makeRejectedPromise(new Error('ORIG_REJ'));
  await assert.rejects(() => hRej.finally(() => 'sync-ok'), /ORIG_REJ/);
  await assert.rejects(() => hRej.finally(() => Promise.resolve('async-ok')), /ORIG_REJ/);
  await assert.rejects(() => hRej.finally(() => { throw new Error('FIN_REJ_THROW'); }), /FIN_REJ_THROW/);
  await assert.rejects(() => hRej.finally(() => Promise.reject(new Error('FIN_REJ_ASYNC'))), /FIN_REJ_ASYNC/);
  assert.equal(await hRej.catch((e) => `caught:${e.message}`), 'caught:ORIG_REJ');

  // isNativePromise edge cases: primitive, throwing Proxy, Symbol.toStringTag Promise
  assert.equal(promiseSafe.isNativePromise(null), false);
  assert.equal(promiseSafe.isNativePromise(42), false);
  const throwingProxy = new Proxy({}, {
    getPrototypeOf() {
      throw new Error('PROTO_TRAP');
    },
  });
  assert.equal(promiseSafe.isNativePromise(throwingProxy), false);
  const tagPromiseLike = { [Symbol.toStringTag]: 'Promise' };
  assert.equal(promiseSafe.isNativePromise(tagPromiseLike), false);
  class SubPromise extends Promise {}
  const subP = new SubPromise((r) => r(1));
  Object.defineProperty(subP, Symbol.toStringTag, { value: 'Spoofed', configurable: true });
  assert.equal(promiseSafe.isNativePromise(subP), true);
  assert.equal(promiseSafe.isNativePromise(Object.freeze(Promise.resolve(1))), true);

  // attachNativePromiseHandlers: own ctor save/restore, non-configurable own ctor, frozen poisoned promise, fake native throwing _PromiseProtoThen
  const pWithOwnCtor = Promise.resolve('v1');
  const customCtor = function Dummy() {};
  Object.defineProperty(pWithOwnCtor, 'constructor', { value: customCtor, writable: true, configurable: true });
  const r1 = await promiseSafe.attachNativePromiseHandlers(pWithOwnCtor, (v) => `${v}!`, undefined);
  assert.equal(r1, 'v1!');
  assert.equal(pWithOwnCtor.constructor, customCtor);

  const pNonConfigCtor = Promise.resolve('v2');
  Object.defineProperty(pNonConfigCtor, 'constructor', { value: Promise, writable: false, configurable: false });
  assert.equal(await promiseSafe.attachNativePromiseHandlers(pNonConfigCtor, undefined, undefined), 'v2');

  const pFrozenPoison = Promise.resolve('v3');
  Object.defineProperty(pFrozenPoison, 'constructor', { value: customCtor, writable: false, configurable: false });
  Object.freeze(pFrozenPoison);
  assert.equal(
    await promiseSafe.attachNativePromiseHandlers(pFrozenPoison, undefined, (err) => err.message),
    'ERR_PROMISE_UNSAFE'
  );
  await assert.rejects(
    () => promiseSafe.attachNativePromiseHandlers(pFrozenPoison, undefined, undefined),
    /ERR_PROMISE_UNSAFE/
  );

  // Fake object passing isNativePromise -> Reflect.apply(Promise.prototype.then, ...) throws TypeError
  const fakeRes = await promiseSafe.attachNativePromiseHandlers(tagPromiseLike, undefined, (err) => err.name);
  assert.equal(fakeRes, 'TypeError');

  // settleWithHandler returning native promise and rejecting without handler
  const pNested = await promiseSafe.attachNativePromiseHandlers(Promise.resolve(5), (n) => Promise.resolve(n * 2));
  assert.equal(pNested, 10);
  const pRejPass = promiseSafe.attachNativePromiseHandlers(Promise.reject(new Error('PASS_REJ')), undefined, undefined);
  await assert.rejects(() => pRejPass, /PASS_REJ/);
  const pFulThrow = promiseSafe.attachNativePromiseHandlers(Promise.resolve(1), () => { throw new Error('FUL_BOOM'); });
  await assert.rejects(() => pFulThrow, /FUL_BOOM/);

  // shadowThenableOnResolvedValue on frozen object
  const frozenObj = Object.freeze({ a: 1 });
  const guardedFrozen = promiseSafe.shadowThenableOnResolvedValue(frozenObj);
  assert.equal(guardedFrozen.a, 1);
  assert.equal(guardedFrozen.then, undefined);
  assert.equal(Object.isFrozen(guardedFrozen), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(guardedFrozen, 'a'), {
    value: 1,
    writable: false,
    enumerable: true,
    configurable: false,
  });

  // observeAsyncValue: getter throws (with recovering onRejected, throwing onRejected, no onRejected)
  const getterThrows = {};
  Object.defineProperty(getterThrows, 'then', {
    get() {
      throw new Error('GETTER_ERR');
    },
  });
  const o1 = promiseSafe.observeAsyncValue(getterThrows, undefined, (e) => `rec:${e.message}`);
  assert.equal(o1.isAsync, true);
  assert.equal(await o1.promise, 'rec:GETTER_ERR');

  const o2 = promiseSafe.observeAsyncValue(getterThrows, undefined, () => { throw new Error('ONREJ_BOOM'); });
  await assert.rejects(() => o2.promise, /ONREJ_BOOM/);

  const o3 = promiseSafe.observeAsyncValue(getterThrows);
  await assert.rejects(() => o3.promise, /GETTER_ERR/);

  // observeAsyncValue: thenable settling twice (resolve then resolve+reject; reject then resolve+throw; sync throw before settle)
  const multiResThenable = {
    then(res, rej) {
      res('first');
      res('second');
      rej(new Error('late-rej'));
    },
  };
  assert.equal(await promiseSafe.observeAsyncValue(multiResThenable, (v) => v + '!').promise, 'first!');

  const multiRejThenable = {
    then(res, rej) {
      rej(new Error('first-rej'));
      res('late-res');
      throw new Error('late-sync-throw');
    },
  };
  assert.equal(
    await promiseSafe.observeAsyncValue(multiRejThenable, undefined, (e) => e.message).promise,
    'first-rej'
  );

  const syncThrowThenable = {
    then() {
      throw new Error('SYNC_THENABLE_BOOM');
    },
  };
  assert.equal(
    await promiseSafe.observeAsyncValue(syncThrowThenable, undefined, (e) => e.message).promise,
    'SYNC_THENABLE_BOOM'
  );

  // safeResolveAndThen: sync success, sync throw + recover, sync throw + onRejected throw, sync throw + no onRejected, no onFulfilled
  assert.equal(await promiseSafe.safeResolveAndThen('plain'), 'plain');
  assert.equal(await promiseSafe.safeResolveAndThen(10, (x) => x + 5), 15);
  assert.equal(
    await promiseSafe.safeResolveAndThen(10, () => { throw new Error('S1'); }, (e) => `fix:${e.message}`),
    'fix:S1'
  );
  await assert.rejects(
    () => promiseSafe.safeResolveAndThen(10, () => { throw new Error('S2'); }, () => { throw new Error('S2_REJ'); }),
    /S2_REJ/
  );
  await assert.rejects(
    () => promiseSafe.safeResolveAndThen(10, () => { throw new Error('S3'); }),
    /S3/
  );
});

// ============================================================================
// 2. theme-i18n.js
// ============================================================================
test('TC-COV95-R02: theme-i18n covers locale normalization, RGB/className/matchMedia detection, media change, storage sync, translate interpolation, and dispose errors', () => {
  assert.equal(normalizeHostLocale(null), null);
  assert.equal(normalizeHostLocale('   '), null);
  assert.equal(normalizeHostLocale('ko-KR'), 'ko');
  assert.equal(normalizeHostLocale('en-US'), 'en');
  assert.equal(normalizeHostLocale('ja-JP'), 'ja-JP');
  assert.equal(normalizeHostLocale('bad locale!'), null);
  assert.ok(buildTokenCss('light').includes('color-scheme: light'));
  assert.ok(buildTokenCss('dark').includes('color-scheme: dark'));

  const { doc, win, html } = createFullMockDom();
  let mqMatches = false;
  const mqListeners = new Set();
  win.matchMedia = () => ({
    get matches() {
      return mqMatches;
    },
    addEventListener(type, fn) {
      if (type === 'change') mqListeners.add(fn);
    },
    removeEventListener() {
      throw new Error('RM_MQ_ERR');
    },
  });

  // Throwing localStorage on initial read & write
  const lsStore = new Map([[HOST_LOCALE_STORAGE_KEY, 'ko']]);
  win.localStorage = {
    getItem(k) {
      return lsStore.has(k) ? lsStore.get(k) : null;
    },
    setItem() {
      throw new Error('LS_WRITE_ERR');
    },
  };

  let persistCount = 0;
  const ti = createThemeAndI18n(doc, win, {
    onPersistLocale() {
      persistCount += 1;
      throw new Error('PERSIST_BOOM');
    },
  });
  assert.equal(persistCount, 1);
  assert.equal(ti.getLocale(), 'ko');

  // Theme detection via className, computed background RGB/rgba/transparent/invalid/throw, and matchMedia
  html.className = 'app light';
  assert.equal(ti.getSnapshot().mode, 'light');
  html.className = 'app light dark';
  assert.equal(ti.getSnapshot().mode, 'dark');
  html.className = '';

  let bgModeVal = 'transparent';
  win.getComputedStyle = () => {
    if (bgModeVal === 'THROW') throw new Error('CS_BOOM');
    return { backgroundColor: bgModeVal };
  };
  assert.equal(ti.getSnapshot().mode, 'dark');
  bgModeVal = 'not-a-color';
  for (const fn of mqListeners) fn();
  assert.equal(ti.getSnapshot().mode, 'dark');
  bgModeVal = 'rgba(255, 255, 255, 0.02)';
  for (const fn of mqListeners) fn();
  assert.equal(ti.getSnapshot().mode, 'dark');
  bgModeVal = 'rgb(245, 245, 245)';
  for (const fn of mqListeners) fn();
  assert.equal(ti.getSnapshot().mode, 'light');
  bgModeVal = 'rgb(12, 14, 18)';
  for (const fn of mqListeners) fn();
  assert.equal(ti.getSnapshot().mode, 'dark');
  bgModeVal = 'THROW';
  for (const fn of mqListeners) fn();
  assert.equal(ti.getSnapshot().mode, 'dark');

  // Media query change event: unchanged mode (early return) then changed mode (notifies listeners + isolates throw)
  const disposers = [];
  const themeHandle = ti.createThemeHandle((d) => disposers.push(d));
  assert.throws(() => themeHandle.onDidChange('not-fn'), /ERR_INVALID_THEME_LISTENER/);
  assert.equal(themeHandle.getMode(), 'dark');
  assert.ok(themeHandle.getTokens()['--ag-bg']);
  assert.ok(themeHandle.getTokenCss().includes('dark'));

  const seenModes = [];
  themeHandle.onDidChange(() => {
    throw new Error('THEME_CB_ERR');
  });
  themeHandle.onDidChange((snap) => seenModes.push(snap.mode));

  bgModeVal = 'transparent';
  for (const fn of mqListeners) fn(); // still dark -> no notify
  assert.deepEqual(seenModes, []);

  mqMatches = true;
  for (const fn of mqListeners) fn(); // dark -> light
  assert.deepEqual(seenModes, ['light']);

  // Locale handle, invalid listener, setLocale edge cases, storage sync, translate fallbacks
  const i18nHandle = ti.createI18nHandle((d) => disposers.push(d));
  assert.throws(() => i18nHandle.onDidChange(123), /ERR_INVALID_I18N_LISTENER/);
  const seenLocales = [];
  i18nHandle.onDidChange((l) => seenLocales.push(l));

  assert.equal(ti.setLocale('bad locale!'), 'ko');
  assert.equal(ti.setLocale('ja-JP', { persist: false }), 'ja-JP');
  assert.equal(ti.t('', null), '');
  assert.equal(ti.t('hi', { en: 'Hi {{name}} {{missing}}' }, { name: 'Ada' }), 'Hi Ada ');
  assert.equal(ti.t('Count {{n}}', { n: 7 }), 'Count 7');
  assert.equal(ti.t('k', { ja: 'ShortJa' }), 'ShortJa');
  assert.equal(ti.t('k', { 'ja-jp': 'ExactJa' }), 'ExactJa');

  // Storage event sync (unrelated key ignored, matching key updates)
  win.dispatchEvent({ type: 'storage', key: 'other', newValue: 'en' });
  win.dispatchEvent({ type: 'storage', key: HOST_LOCALE_STORAGE_KEY, newValue: 'en' });
  assert.equal(ti.getLocale(), 'en');
  assert.ok(seenLocales.includes('ja-JP'));
  assert.ok(seenLocales.includes('en'));

  // Dispose with throwing removeEventListener
  win.removeEventListener = () => {
    throw new Error('RM_WIN_ERR');
  };
  ti.dispose();
  assert.ok(disposers.length >= 2);

  // Separate instance testing doc.documentElement.lang, win.navigator.language, throwing matchMedia/localStorage/addEventListener
  const dom2 = createFullMockDom();
  dom2.doc.body = null;
  dom2.win.localStorage = {
    getItem() {
      throw new Error('LS_READ_ERR');
    },
  };
  dom2.win.matchMedia = () => {
    throw new Error('MM_ERR');
  };
  dom2.win.addEventListener = () => {
    throw new Error('ADD_WIN_ERR');
  };
  dom2.win.navigator = { language: 'fr-FR' };
  const ti2 = createThemeAndI18n(dom2.doc, dom2.win);
  assert.equal(ti2.getLocale(), 'fr-FR');
  dom2.html.lang = 'de-DE';
  assert.equal(ti2.getLocale(), 'de-DE');
  dom2.html.lang = '';
  dom2.win.navigator = {
    get language() {
      throw new Error('NAV_ERR');
    },
  };
  assert.equal(ti2.getLocale(), 'en');
  ti2.dispose();
});

// ============================================================================
// 3. placement-engine.js
// ============================================================================
test('TC-COV95-R03: placement-engine covers drawer styles, ResizeObserver, RAF cancel/fire, onUpdate error isolation, and fallback geometry', () => {
  const { doc, win, body } = createFullMockDom();
  win.innerWidth = 0;
  win.innerHeight = NaN;

  const fakeSurfaceGeom = {
    getSurfaceBounds(arg) {
      const id = typeof arg === 'string' ? arg : arg.surface;
      return {
        surfaceId: id,
        left: 20,
        top: 40,
        right: 1000,
        bottom: 700,
        width: 980,
        height: 660,
        centerX: 510,
        centerY: 370,
        viewport: { width: 1024, height: 768 },
      };
    },
  };

  const peNoGeom = createPlacementEngine(doc, win, { uiAnchors: { bad: ['[invalid'] } });
  const centerDefault = peNoGeom.computePlacement();
  assert.equal(centerDefault.zone, 'surface-center');

  // Anchor with throwing getBoundingClientRect + invalid prefer + huge margin (max < min clamp)
  const badAnchor = doc.createElement('div');
  badAnchor.getBoundingClientRect = () => {
    throw new Error('RECT_ERR');
  };
  const fallbackFromBadAnchor = peNoGeom.computePlacement(
    { zone: 'anchor', anchorEl: badAnchor, prefer: 123, margin: 900, disableMobileSheet: true },
    { width: 300, height: 200 }
  );
  assert.equal(fallbackFromBadAnchor.zone, 'surface-center');

  const okAnchor = doc.createElement('div');
  okAnchor.setMockRect({ left: 200, top: 200, width: 80, height: 30, right: 280, bottom: 230 });
  const pe = createPlacementEngine(doc, win, { surfaceGeometry: fakeSurfaceGeom });
  const anchored = pe.computePlacement(
    { zone: 'anchor', surface: 'main', anchorEl: okAnchor, prefer: 'unknown-bad', width: 220, height: 140 }
  );
  assert.equal(anchored.zone, 'anchor');
  assert.equal(anchored.resolvedSide, 'bottom');

  // applyPlacementStyles null guard + drawer height styling
  assert.equal(pe.applyPlacementStyles(null, null), null);
  const drawerEl = doc.createElement('div');
  const innerEl = doc.createElement('div');
  drawerEl.appendChild(innerEl);
  body.appendChild(drawerEl);

  const roCallbacks = [];
  let roDisconnected = false;
  win.ResizeObserver = class FakeRO {
    constructor(cb) {
      roCallbacks.push(cb);
    }
    observe() {}
    disconnect() {
      roDisconnected = true;
    }
  };
  let rafCb = null;
  let cancelledRafId = null;
  win.requestAnimationFrame = (cb) => {
    rafCb = cb;
    return 77;
  };
  win.cancelAnimationFrame = (id) => {
    cancelledRafId = id;
  };

  const updates = [];
  const tracker = pe.trackElementPlacement(drawerEl, { zone: 'drawer', side: 'left', width: 300 }, (pos) => {
    updates.push(pos);
    if (updates.length === 2) throw new Error('ON_UPDATE_BOOM');
  });
  assert.equal(drawerEl.style.height, '660px');
  assert.equal(updates.length, 1);

  // Trigger ResizeObserver -> second update throws and is isolated
  roCallbacks[0]();
  assert.equal(updates.length, 2);

  // Dispose BEFORE RAF fires -> cancels RAF, disconnects RO, idempotent second dispose
  win.removeEventListener = () => {
    throw new Error('RM_ERR');
  };
  tracker.dispose();
  tracker.dispose();
  assert.equal(cancelledRafId, 77);
  assert.equal(roDisconnected, true);
  assert.equal(tracker.reposition(), null);

  // Second tracker where RAF fires & getBoundingClientRect throws
  const throwEl = doc.createElement('div');
  throwEl.getBoundingClientRect = () => {
    throw new Error('MEAS_BOOM');
  };
  const tracker2 = pe.trackElementPlacement(throwEl, { zone: 'sheet' });
  assert.equal(throwEl.style.width, '100vw');
  if (rafCb) rafCb();
  tracker2.dispose();
});

// ============================================================================
// 4. status-item-registry.js
// ============================================================================
test('TC-COV95-R04: status-item-registry covers fallback clicks, shadow theme, extraNoTranslateAttrs, delegation sync/removeItem, and validation errors', () => {
  const { doc, win, body } = createFullMockDom({ withShadow: true });
  let themeMode = 'dark';
  const fakeTheme = {
    getSnapshot: () => ({ mode: themeMode }),
    buildTokenCss: (m) => `:host { --mode: ${m}; }`,
  };

  let delegatedSvc = null;
  const serviceBus = {
    getInternalService(name) {
      return name === 'host.statusbar' && delegatedSvc ? { impl: delegatedSvc } : null;
    },
  };

  const sir = createStatusItemRegistry(doc, win, {
    serviceBus,
    themeAndI18n: fakeTheme,
    extraNoTranslateAttributes: ['data-custom-nt'],
    surface: 'remote-web',
  });

  // Validation error
  assert.throws(() => sir.registerStatusItem('p1', null), /ERR_INVALID_STATUS_ITEM_ID/);
  assert.throws(() => sir.registerStatusItem('p1', { id: '   ' }), /ERR_INVALID_STATUS_ITEM_ID/);

  // Register two fallback items with different priorities & click handler (including throwing one)
  const clicks = [];
  const hA = sir.registerStatusItem('p1', {
    id: 'a',
    align: 'left',
    priority: 50,
    badge: '9',
    onClick: (ev) => clicks.push(ev),
  });
  const hB = sir.registerStatusItem('p1', {
    id: 'b',
    label: 'B',
    priority: 10,
    onClick: () => {
      throw new Error('FALLBACK_CLICK_BOOM');
    },
  });

  const hostDiv = body.querySelector('[data-addon-host-fallback-statusbar="1"]');
  assert.ok(hostDiv);
  assert.equal(hostDiv.getAttribute('data-custom-nt'), 'true');
  const btns = doc._getShadowRoot(hostDiv).querySelectorAll('button');
  assert.equal(btns.length, 2);
  // First button is priority 10 ('b'), second is priority 50 ('a')
  btns[1].dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(clicks.length, 0);
  btns[1].dispatchEvent({ type: 'click', isTrusted: true, shiftKey: true });
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].shiftKey, true);
  // Throwing onClick is isolated
  assert.doesNotThrow(() => btns[0].dispatchEvent({ type: 'click', isTrusted: true }));

  // Switch theme mode & re-render fallback bar
  themeMode = 'light';
  hA.update({ label: 'A2', icon: '★', tooltip: 'T' });
  hA.update(null); // no-op

  // Now enable delegated service WITHOUT .dispose on handle (so removeItem is used)
  const capturedDelegated = [];
  const removedItems = [];
  delegatedSvc = {
    registerItem(spec) {
      capturedDelegated.push(spec);
      if (spec.id === 'throw-item') throw new Error('REG_FAIL');
      return null; // exercises `res || { delegated: true }` and `removeItem` on dispose!
    },
    removeItem(pid, id) {
      removedItems.push(`${pid}:${id}`);
    },
  };
  sir.syncDelegation();
  assert.equal(capturedDelegated.length, 2);
  // Invoke delegated onClick callback captured during syncDelegation
  const anchor = doc.createElement('button');
  capturedDelegated.find((s) => s.id === 'a').onClick({ ctrlKey: true, anchorEl: anchor });
  assert.equal(clicks.length, 2);
  assert.equal(clicks[1].anchorEl, anchor);

  // Register a new item while delegated + invoke its captured onClick + test throwing registerItem
  const hC = sir.registerStatusItem('p1', {
    id: 'c',
    label: 'C',
    onClick: (ev) => clicks.push(ev),
  });
  capturedDelegated.find((s) => s.id === 'c').onClick({ altKey: true, anchorEl: anchor });
  assert.equal(clicks.length, 3);
  assert.equal(clicks[2].altKey, true);

  sir.registerStatusItem('p1', { id: 'throw-item', label: 'Err' });

  // invokeStatusItem with anchorEl
  assert.equal(sir.invokeStatusItem('p1', 'c', { metaKey: true, anchorEl: anchor }).ok, true);

  // Dispose calls removeItem when handle had no .dispose; second dispose is no-op
  hC.dispose();
  hC.dispose();
  assert.ok(removedItems.includes('p1:c'));
  hA.dispose();
  hB.dispose();
  sir.disposePlugin('p1');

  // Null-doc safety check
  const sirNull = createStatusItemRegistry(null, null, { surface: 'remote-web' });
  sirNull.registerStatusItem('p1', { id: 'x', label: 'X' });
  sirNull.disposePlugin('p1');
});

// ============================================================================
// 5. toast-manager.js
// ============================================================================
test('TC-COV95-R05: toast-manager covers shadow toast actions/close, confirm & prompt dialogs, IME/Enter, cancel, portal claim, and disposePlugin', async () => {
  const { doc, win, body } = createFullMockDom({ withShadow: true });
  const fakeTheme = {
    getSnapshot: () => ({ mode: 'light' }),
    buildTokenCss: () => ':host {}',
    t: (fallback, dict) => (dict && dict.ko) || fallback,
  };
  const claims = [];
  const tm = createToastAndDialogManager(doc, win, {
    themeAndI18n: fakeTheme,
    extraNoTranslateAttributes: ['data-toast-nt'],
    onPortalClaimChange(id, active) {
      claims.push([id, active]);
      if (claims.length === 2) throw new Error('CLAIM_BOOM');
    },
  });

  // Toast with action, untrusted clicks, throwing action callback, durationMs: 0, missing displayName
  const t1 = tm.showToast({ pluginId: 'p-t' }, null);
  t1.dismiss();
  t1.dismiss();

  let actCalled = 0;
  const t2 = tm.showToast(
    { pluginId: 'p-t', displayName: 'ToastPlug' },
    {
      variant: 'unknown-variant',
      message: 'Click me',
      durationMs: 0,
      action: {
        label: 'Do it',
        onClick() {
          actCalled += 1;
          throw new Error('ACTION_BOOM');
        },
      },
    }
  );
  const toastHost = body.querySelector('[data-addon-host-toast-root="1"]');
  assert.equal(toastHost.shadowRoot, null, 'Toast host shadowRoot must be closed');
  const toastSr = doc._getShadowRoot(toastHost);
  const closeBtn = toastSr.querySelector('.ag-toast-close');
  const actBtn = toastSr.querySelector('.ag-toast-btn');
  closeBtn.dispatchEvent({ type: 'click', isTrusted: false });
  actBtn.dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(actCalled, 0);
  actBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(actCalled, 1);
  t2.dismiss();

  // Confirm dialog: string shorthand, prevFocus restore, destructive button, cancel & confirm clicks
  let prevFocusRestored = 0;
  doc.activeElement = {
    focus() {
      prevFocusRestored += 1;
    },
  };
  const confirmPromise = tm.confirm({ pluginId: 'p-t' }, 'Confirm this?');
  const dlg1 = body.querySelector('dialog[data-addon-host-modal-dialog="1"]');
  assert.ok(dlg1);
  assert.equal(dlg1.firstChild.shadowRoot, null, 'Confirm dialog shadowRoot must be closed');
  const sr1 = doc._getShadowRoot(dlg1.firstChild);
  const confirmBtn1 = sr1.querySelector('[data-ag-dialog-confirm="1"]');
  confirmBtn1.dispatchEvent({ type: 'click', isTrusted: false });
  confirmBtn1.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(await confirmPromise, true);
  assert.equal(prevFocusRestored, 1);

  // Confirm dialog cancelled via cancel button + destructive flag
  const confirmPromise2 = tm.confirm({ pluginId: 'p-t', displayName: 'DP' }, { message: 'Delete?', destructive: true });
  const dlg2 = body.querySelector('dialog[data-addon-host-modal-dialog="1"]');
  assert.equal(dlg2.firstChild.shadowRoot, null);
  const sr2 = doc._getShadowRoot(dlg2.firstChild);
  const cancelBtn2 = sr2.querySelector('[data-ag-dialog-cancel="1"]');
  cancelBtn2.dispatchEvent({ type: 'click', isTrusted: false });
  cancelBtn2.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(await confirmPromise2, false);

  // Prompt dialog: password input, IME Enter guard, real Enter submit
  const promptP1 = tm.prompt(
    { pluginId: 'p-t', displayName: 'DP' },
    { title: 'Secret', message: 'Enter key', inputType: 'password', defaultValue: 'init', placeholder: 'key...' }
  );
  const dlg3 = body.querySelector('dialog[data-addon-host-modal-dialog="1"]');
  assert.equal(dlg3.firstChild.shadowRoot, null);
  const sr3 = doc._getShadowRoot(dlg3.firstChild);
  const input3 = sr3.querySelector('input');
  input3.value = 'typed-secret';
  input3.dispatchEvent({ type: 'keydown', key: 'a', isTrusted: true });
  input3.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true, isTrusted: true });
  input3.dispatchEvent({ type: 'keydown', key: 'Enter', keyCode: 229, isTrusted: true });
  input3.dispatchEvent({ type: 'keydown', key: 'Enter', isTrusted: false });
  input3.dispatchEvent({ type: 'keydown', key: 'Enter', isTrusted: true });
  assert.equal(await promptP1, 'typed-secret');

  // Prompt dialog: string shorthand + <dialog> cancel event (untrusted ignored, trusted cancels)
  const promptP2 = tm.prompt({ pluginId: 'p-t' }, 'Your name?');
  const dlg4 = body.querySelector('dialog[data-addon-host-modal-dialog="1"]');
  let preventedUntrusted = false;
  dlg4.dispatchEvent({ type: 'cancel', preventDefault: () => { preventedUntrusted = true; } });
  assert.equal(preventedUntrusted, true);
  assert.equal(tm.listDialogSnapshots().length, 1);
  let prevented = false;
  dlg4.dispatchEvent({ type: 'cancel', isTrusted: true, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(await promptP2, null);

  // Prompt dialog closed via disposePlugin
  const promptP3 = tm.prompt({ pluginId: 'p-t' }, { message: 'Pending' });
  tm.disposePlugin('p-t');
  assert.equal(await promptP3, null);
});

// ============================================================================
// 7. surface-geometry.js
// ============================================================================
test('TC-COV95-R07: surface-geometry covers clientWidth fallback, invalid rects, querySelector fallback, top/bottom chrome subtraction, and anchor-container', () => {
  const { doc, win, html, body } = createFullMockDom();
  win.innerWidth = 0;
  win.innerHeight = 0;
  html.clientWidth = 1000;
  html.clientHeight = 700;

  // Top bar + bottom bar + hidden right bar + portal-wrapped node
  const topBar = doc.createElement('div');
  topBar.setAttribute('data-top', '1');
  topBar.setMockRect({ left: 0, top: 0, width: 1000, height: 60, right: 1000, bottom: 60 });
  body.appendChild(topBar);

  const bottomBar = doc.createElement('div');
  bottomBar.setAttribute('data-bottom', '1');
  bottomBar.setMockRect({ left: 0, top: 650, width: 1000, height: 50, right: 1000, bottom: 700 });
  body.appendChild(bottomBar);

  const hiddenRight = doc.createElement('div');
  hiddenRight.setAttribute('data-right', '1');
  hiddenRight.isConnected = false;
  body.appendChild(hiddenRight);

  const sg = createSurfaceGeometry(doc, win, {
    uiSurfaces: {
      b: { priority: 5, safeInsets: { top: -10, left: 'bad' } },
      a: {
        priority: 5,
        excludeTopSelectors: ['[data-top="1"]'],
        excludeBottomSelectors: ['[data-bottom="1"]'],
        excludeRightSelectors: ['[data-right="1"]'],
      },
      crushed: {
        priority: 1,
        excludeTopSelectors: ['[data-crushed-top="1"]'],
        excludeBottomSelectors: ['[data-crushed-bot="1"]'],
        excludeLeftSelectors: ['[data-crushed-left="1"]'],
        excludeRightSelectors: ['[data-crushed-right="1"]'],
      },
      badRect: {
        priority: 0,
        selectors: ['[data-bad-rect="1"]', '[data-throw-rect="1"]', '[data-nan-rect="1"]'],
      },
    },
  });

  // Top + bottom chrome subtraction succeeds (lines 331-357)
  const aBounds = sg.getSurfaceBounds('a');
  assert.equal(aBounds.matched, true);
  assert.equal(aBounds.source, 'chrome-subtracted');
  assert.equal(aBounds.top, 60);
  assert.equal(aBounds.bottom, 650);

  // Crushed chrome subtraction where remaining width < minWidth returns viewport fallback (lines 362-364)
  const cLeft = doc.createElement('div');
  cLeft.setAttribute('data-crushed-left', '1');
  cLeft.setMockRect({ left: 0, top: 0, width: 550, height: 700, right: 550, bottom: 700 });
  const cRight = doc.createElement('div');
  cRight.setAttribute('data-crushed-right', '1');
  cRight.setMockRect({ left: 480, top: 0, width: 520, height: 700, right: 1000, bottom: 700 });
  body.appendChild(cLeft);
  body.appendChild(cRight);
  const crushedBounds = sg.getSurfaceBounds('crushed');
  assert.equal(crushedBounds.matched, false);
  assert.equal(crushedBounds.source, 'viewport');

  // Invalid/throwing/NaN rect elements
  const noRectEl = doc.createElement('div');
  noRectEl.setAttribute('data-bad-rect', '1');
  delete noRectEl.getBoundingClientRect;
  const throwRectEl = doc.createElement('div');
  throwRectEl.setAttribute('data-throw-rect', '1');
  throwRectEl.getBoundingClientRect = () => {
    throw new Error('RECT_FAIL');
  };
  const nanRectEl = doc.createElement('div');
  nanRectEl.setAttribute('data-nan-rect', '1');
  nanRectEl.getBoundingClientRect = () => ({ left: NaN, top: 0, width: 100, height: 100 });
  body.appendChild(noRectEl);
  body.appendChild(throwRectEl);
  body.appendChild(nanRectEl);
  assert.equal(sg.getSurfaceBounds('badRect').matched, false);

  // Anchor-container path (inset pane + disconnected anchor)
  const insetPane = doc.createElement('div');
  insetPane.getBoundingClientRect = () => ({ left: 260, top: 40, width: 600, height: 500 }); // no right/bottom
  const anchorChild = doc.createElement('button');
  insetPane.appendChild(anchorChild);
  body.appendChild(insetPane);
  const anchorRes = sg.getSurfaceBounds({ surface: 'badRect', anchorEl: anchorChild });
  assert.equal(anchorRes.matched, true);
  assert.equal(anchorRes.source, 'anchor-container');

  anchorChild.isConnected = false;
  assert.equal(sg.getSurfaceBounds({ surface: 'badRect', anchorEl: anchorChild }).matched, false);

  // Document with ONLY querySelector (no querySelectorAll) + throwing querySelector + 0x0 viewport
  const qOnlyDoc = {
    documentElement: { clientWidth: 0, clientHeight: 0 },
    querySelector(sel) {
      if (sel === '[throw]') throw new Error('QS_ERR');
      if (sel === '[hit]') {
        return {
          nodeType: 1,
          getBoundingClientRect: () => ({ left: 10, top: 10, width: 300, height: 200 }),
        };
      }
      return null;
    },
  };
  const sgQ = createSurfaceGeometry(qOnlyDoc, {}, {
    uiSurfaces: {
      s1: { selectors: ['[throw]', '[hit]'] },
    },
  });
  const s1Res = sgQ.getSurfaceBounds('s1');
  assert.equal(s1Res.matched, true);
  assert.equal(s1Res.width, 300);

  // Document where querySelectorAll throws
  const throwQsaDoc = {
    documentElement: { clientWidth: 800, clientHeight: 600 },
    querySelectorAll() {
      throw new Error('QSA_BOOM');
    },
  };
  const sgThrowQsa = createSurfaceGeometry(throwQsaDoc, {}, {
    uiSurfaces: { s1: { selectors: ['.x'] } },
  });
  assert.equal(sgThrowQsa.getSurfaceBounds('s1').matched, false);
});

// ============================================================================
// 8. style-manager.js
// ============================================================================
test('TC-COV95-R08: style-manager covers CSS syntax/escape edge branches, @keyframes scoping, head-to-shadow migration, and unregisterShadowRoot variants', () => {
  // Non-string CSS
  assert.equal(validateSafeCssText(123).reason, 'ERR_CSS_NOT_STRING');
  // Out-of-range hex escape + dangerous unquoted hex escape (\22)
  assert.equal(validateSafeCssText('.a { content: "\\ffffff "; }').ok, true);
  assert.equal(validateSafeCssText('.a\\22 { color: red; }').reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  assert.equal(validateSafeCssText('.a\\ffffff { color: red; }').reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  // Unquoted url( at EOF and unclosed url(
  assert.equal(validateSafeCssText('.a { background: url(   ').reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  assert.equal(validateSafeCssText('.a { background: url(http://example.com').reason, 'ERR_FORBIDDEN_CSS_SYNTAX');

  // Sibling selector combinators (escaped quote in attr, space+backslash, space+ident, leading +)
  assert.equal(
    validateSafeCssText('body[data-x="a\\"b"] + .evil { color: red; }', { scope: 'owner' }).reason,
    'ERR_FORBIDDEN_CSS_SELECTOR'
  );
  assert.equal(
    validateSafeCssText('+ .evil { color: red; }', { scope: 'owner' }).reason,
    'ERR_FORBIDDEN_CSS_SELECTOR'
  );
  assert.equal(
    validateSafeCssText('body \\.cls { color: red; }', { scope: 'owner' }).ok,
    true
  );
  assert.equal(
    validateSafeCssText('body [data-x="1"] { color: red; }', { scope: 'owner' }).ok,
    true
  );
  assert.equal(
    validateSafeCssText('body div { color: red; }', { scope: 'owner' }).ok,
    true
  );

  // scopeCssToOwner: multi-selector list, :host, empty selector, @keyframes, brackets & escapes in body, unbalanced brace fallback
  const scoped = scopeCssToOwner(
    ':host, , .card, body .inner { content: "x"; attr: [a]; } @keyframes spin { from { opacity: 0; } to { opacity: 1; } }',
    'p1'
  );
  assert.ok(scoped.includes(':host'));
  assert.ok(scoped.includes('[data-addon-host-owner="p1"] .card'));
  assert.ok(scoped.includes('@keyframes spin'));

  const withEscapedBody = scopeCssToOwner('.x { content: \\a; margin: [1]; }', 'p1');
  assert.ok(withEscapedBody.includes('[data-addon-host-owner="p1"] .x'));
  const unclosedScoped = scopeCssToOwner('.x { color: red;', 'p1');
  assert.ok(unclosedScoped.includes('color: red;'));

  // createStyleManager: slot style injected BEFORE shadow root -> migrates out of head on registerShadowRoot
  const { doc, head } = createFullMockDom();
  const sm = createStyleManager(doc);
  sm.registerShadowRoot('p1', 's1', null); // no-op

  const trustedMeta = { pluginId: 'p1', trustLevel: 'trusted', hasDocumentTransformSlot: true };
  const globalEl = sm.injectStyle(trustedMeta, 'g1', '.g { color: blue; }');
  assert.equal(globalEl.getAttribute('data-addon-host-style-scope'), 'global');

  const ownerMeta = { pluginId: 'p1', trustLevel: 'trusted' };
  const slotStyleEl = sm.injectStyle(ownerMeta, 'slot-css', '.btn { color: green; }', { slotId: 's1' });
  assert.equal(slotStyleEl.parentNode, head);

  const sr = doc.createElement('div');
  sm.registerShadowRoot('p1', 's1', sr);
  assert.equal(slotStyleEl.parentNode, null); // removed from head
  assert.ok(sr.querySelector('style'));

  // unregisterShadowRoot with unknown sr, then with null (removes all)
  const otherSr = doc.createElement('div');
  sm.unregisterShadowRoot('p1', 's1', otherSr);
  sm.unregisterShadowRoot('p1', 's1', null);
  assert.equal(sr.childNodes.length, 0);

  // doc without head -> falls back to documentElement
  const domNoHead = createFullMockDom();
  domNoHead.doc.head = null;
  const sm2 = createStyleManager(domNoHead.doc);
  const el2 = sm2.injectStyle(ownerMeta, 's2', '.x { color: red; }');
  assert.equal(el2.parentNode, domNoHead.html);
  sm2.disposePluginStyles('p1');
});

// ============================================================================
// 9. ui-schema-renderer.js
// ============================================================================
test('TC-COV95-R09: ui-schema-renderer covers nested state fields, proto guards, invalid trees, root replacement, child reorder/removal, and locale switch errors', () => {
  const { doc, body } = createFullMockDom();
  const container = doc.createElement('div');
  container.appendChild(doc.createElement('span')); // pre-existing child cleared on mount
  body.appendChild(container);

  // Invalid initial tree
  assert.throws(() => createSchemaUiController(doc, container, { tree: { type: 'bogus' } }));

  const actions = [];
  const ctrl = createSchemaUiController(doc, container, {
    tree: {
      type: 'stack',
      id: 'root',
      children: [
        { type: 'input', id: 'nested-in', field: 'a.b.c', inputType: 'text' },
        { type: 'input', id: 'proto-in', field: 'a.__proto__.x', inputType: 'text' },
        { type: 'input', id: 'no-field-in', inputType: 'text' },
        { type: 'toggle', id: 'no-field-tg', label: 'T' },
        { type: 'textarea', id: 'no-field-ta' },
        { type: 'select', id: 'no-field-sl', options: ['x', 'y'] },
        {
          type: 'segmented',
          id: 'seg-str',
          options: ['one', 'two'],
          disabledWhen: { field: 'lock', eq: true },
        },
        { type: 'slider', id: 'no-field-sd' },
        { type: 'button', id: 'no-act-btn', label: 'Btn' },
        { type: 'list', id: 'list-id-fb', items: [{ id: 'it-1', label: 'One', actionId: 'act1' }] },
        { type: 'text', id: 'cond-txt', text: 'Cond', visibleWhen: { field: 'show', eq: true } },
      ],
    },
    state: null,
    onChange() {
      throw new Error('ONCHANGE_BOOM');
    },
    onAction(a) {
      actions.push(a);
      if (a.actionId === 'act1') throw new Error('ONACTION_BOOM');
    },
  });

  // Nested state write & proto guard
  const nestedIn = ctrl.getElementById('nested-in');
  nestedIn.value = 'deep';
  nestedIn.dispatchEvent({ type: 'input', isTrusted: true });
  assert.equal(ctrl.getState().a.b.c, 'deep');

  const protoIn = ctrl.getElementById('proto-in');
  protoIn.value = 'hack';
  protoIn.dispatchEvent({ type: 'input', isTrusted: true });
  assert.equal(({}).x, undefined);

  // Fallback to node.id when field omitted + untrusted event guards
  const noFieldIn = ctrl.getElementById('no-field-in');
  noFieldIn.value = 'v';
  noFieldIn.dispatchEvent({ type: 'input', isTrusted: true });
  assert.equal(ctrl.getState()['no-field-in'], 'v');
  noFieldIn.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(ctrl.getState()['no-field-in'], 'v');

  const tg = ctrl.getElementById('no-field-tg');
  tg.checked = true;
  tg.dispatchEvent({ type: 'change', isTrusted: false });
  assert.notEqual(ctrl.getState()['no-field-tg'], true);
  tg.dispatchEvent({ type: 'change', isTrusted: true });
  assert.equal(ctrl.getState()['no-field-tg'], true);

  const ta = ctrl.getElementById('no-field-ta');
  ta.value = 'ta-v';
  ta.dispatchEvent({ type: 'input', isTrusted: true });
  assert.equal(ctrl.getState()['no-field-ta'], 'ta-v');

  const sl = ctrl.getElementById('no-field-sl');
  sl.value = 'y';
  sl.dispatchEvent({ type: 'change', isTrusted: false });
  assert.notEqual(ctrl.getState()['no-field-sl'], 'y');
  sl.dispatchEvent({ type: 'change', isTrusted: true });
  assert.equal(ctrl.getState()['no-field-sl'], 'y');

  const sd = ctrl.getElementById('no-field-sd');
  sd.value = '42';
  sd.dispatchEvent({ type: 'input', isTrusted: true });
  assert.equal(ctrl.getState()['no-field-sd'], 42);

  const btn = ctrl.getElementById('no-act-btn');
  btn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.ok(actions.some((a) => a.actionId === 'no-act-btn'));

  // List item payload fallback to item.id + untrusted click ignored
  const listBtn = ctrl.getElementById('list-id-fb').querySelector('button');
  listBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.ok(actions.some((a) => a.actionId === 'act1' && a.payload === 'it-1'));

  // Segmented disabledWhen + same-options patch branch
  ctrl.update(
    {
      type: 'stack',
      id: 'root',
      children: [
        {
          type: 'segmented',
          id: 'seg-str',
          options: ['one', 'two'],
          disabledWhen: { field: 'lock', eq: true },
        },
        { type: 'list', id: 'list-id-fb', items: [{ id: 'it-2', label: 'Two', actionId: 'act2' }] },
      ],
    },
    { lock: true, 'seg-str': 'two' }
  );
  const segBtn0 = ctrl.getElementById('seg-str').childNodes[0];
  segBtn0.dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(ctrl.getState()['seg-str'], 'two');
  segBtn0.dispatchEvent({ type: 'click', isTrusted: true }); // disabled -> ignored
  assert.equal(ctrl.getState()['seg-str'], 'two');

  const patchedListBtn = ctrl.getElementById('list-id-fb').querySelector('button');
  patchedListBtn.dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(actions.filter((a) => a.actionId === 'act2').length, 0);
  patchedListBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.ok(actions.some((a) => a.actionId === 'act2' && a.payload === 'it-2'));

  // Reorder children + add new child (covers syncChildOrder insertBefore and removeChild)
  ctrl.update({
    type: 'stack',
    id: 'root',
    children: [
      { type: 'text', id: 'new-first', text: 'First' },
      { type: 'list', id: 'list-id-fb', items: [{ id: 'it-2', label: 'Two' }] },
      { type: 'segmented', id: 'seg-str', options: ['one', 'two'] },
    ],
  });
  const rootChildren = ctrl.getElementById('root').childNodes;
  assert.equal(rootChildren.length, 3);
  assert.equal(rootChildren[0] === ctrl.getElementById('new-first'), true);
  assert.equal(rootChildren[1] === ctrl.getElementById('list-id-fb'), true);
  assert.equal(rootChildren[2].contains(ctrl.getElementById('seg-str')), true);

  // Invalid tree on update
  assert.throws(() => ctrl.update({ type: 'invalid-node' }));

  // Root replacement (new root type/id -> covers reconcileNode freshEl + collectIds + root replace + stale ID delete)
  ctrl.update({
    type: 'row',
    id: 'new-root',
    children: [{ type: 'badge', id: 'b-new', text: 'Fresh' }],
  });
  assert.equal(ctrl.getElementById('seg-str'), null);
  assert.ok(ctrl.getElementById('b-new'));

  // createHeaderLocaleSwitch & buildOverlayChrome edge cases
  const swNull = createHeaderLocaleSwitch(doc, null);
  assert.equal(swNull.element.childNodes.length, 2);
  assert.equal(swNull.element.childNodes[0].getAttribute('aria-pressed'), 'false');
  assert.equal(swNull.element.childNodes[1].getAttribute('aria-pressed'), 'true');
  swNull.element.childNodes[0].dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(swNull.element.childNodes[0].getAttribute('aria-pressed'), 'false');
  swNull.element.childNodes[0].dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(swNull.element.childNodes[0].getAttribute('aria-pressed'), 'true');
  assert.equal(swNull.element.childNodes[1].getAttribute('aria-pressed'), 'false');
  swNull.dispose();

  const swThrow = createHeaderLocaleSwitch(doc, {
    getLocale: () => 'ko',
    onLocaleDidChange() {
      throw new Error('SUB_BOOM');
    },
  });
  assert.equal(swThrow.element.childNodes[0].getAttribute('aria-pressed'), 'true');
  swThrow.dispose();

  let unsubCalled = 0;
  const swUnsubThrow = createHeaderLocaleSwitch(doc, {
    getLocale: () => 'en',
    onLocaleDidChange: () => () => {
      unsubCalled += 1;
      throw new Error('UNSUB_BOOM');
    },
  });
  assert.equal(swUnsubThrow.element.childNodes[1].getAttribute('aria-pressed'), 'true');
  swUnsubThrow.dispose();
  assert.equal(unsubCalled, 1);

  const sr = doc.createElement('div');
  const chrome = buildOverlayChrome(doc, sr, { title: 'Init', displayName: '', closable: false });
  assert.equal(sr.querySelector('.ag-ui-title').textContent, 'Init');
  assert.equal(sr.querySelector('.ag-ui-attribution').textContent, 'Addon: Unknown');
  assert.equal(sr.querySelector('.ag-ui-close'), null);
  chrome.setTitle(null);
  assert.equal(sr.querySelector('.ag-ui-title').textContent, '');
  chrome.disposeChrome();
});

// ============================================================================
// 10. section-action-registry.js
// ============================================================================
test('TC-COV95-REN-01: section-action-registry covers shield attrs, existing style reuse, heading/sibling row mounts, order tie-break, dedup, click args, observer errors, and invoke error isolation', () => {
  const { doc, win, head, body } = createFullMockDom();

  // Pre-existing style reused by ensureStyle()
  const preStyle = doc.createElement('style');
  preStyle.setAttribute(SECTION_STYLE_ATTR, '1');
  head.appendChild(preStyle);

  // Build heading rows:
  // 1) Row with sibling interactive button BEFORE heading (hits line 258!)
  const rowBefore = doc.createElement('div');
  const beforeBtn = doc.createElement('div');
  beforeBtn.setAttribute('role', 'button');
  const headBefore = doc.createElement('h2');
  headBefore.textContent = 'Servers (3)';
  rowBefore.appendChild(beforeBtn);
  rowBefore.appendChild(headBefore);
  body.appendChild(rowBefore);

  // 2) Row with sibling container holding a button (Priority 1)
  const rowBox = doc.createElement('div');
  const headBox = doc.createElement('span');
  headBox.textContent = 'Models (abc)';
  const actionsDiv = doc.createElement('div');
  actionsDiv.appendChild(doc.createElement('button'));
  rowBox.appendChild(headBox);
  rowBox.appendChild(actionsDiv);
  body.appendChild(rowBox);

  // 3) Heading with requireSiblingActions: true but NO siblings -> null mount
  const rowLonely = doc.createElement('div');
  const headLonely = doc.createElement('h3');
  headLonely.textContent = 'Lonely';
  rowLonely.appendChild(headLonely);
  body.appendChild(rowLonely);

  // 4) Heading whose direct parent is body -> null mount (lines 278-280)
  const bodyDirectHead = doc.createElement('h4');
  bodyDirectHead.textContent = 'DirectBody';
  body.appendChild(bodyDirectHead);

  // 5) Excluded ancestor with throwing el.matches (lines 154-157)
  const exclWrap = doc.createElement('div');
  exclWrap.setAttribute('data-excl', '1');
  exclWrap.matches = () => {
    throw new Error('MATCHES_ERR');
  };
  const exclHead = doc.createElement('span');
  exclHead.textContent = 'ExcludedOnly';
  exclWrap.appendChild(exclHead);
  body.appendChild(exclWrap);

  const moList = [];
  win.MutationObserver = class FakeMO {
    constructor(cb) {
      this.cb = cb;
      this.observeCount = 0;
      this.disconnectCount = 0;
      moList.push(this);
    }
    observe() {
      this.observeCount += 1;
    }
    takeRecords() {
      return [];
    }
    disconnect() {
      this.disconnectCount += 1;
    }
  };

  const reg = createSectionActionRegistry(doc, win, {
    extraNoTranslateAttributes: ['data-sec-extra', ''],
    themeAndI18n: {
      createThemeHandle() {
        throw new Error('THEME_INIT_BOOM');
      },
    },
    uiSectionTargets: {
      'before-row': {
        rootSelectors: ['', 'body'],
        headingTexts: ['Servers'],
        maxParentDepth: 2,
      },
      'box-row': {
        headingTexts: ['Models (abc)'],
      },
      lonely: {
        headingTexts: ['Lonely'],
        requireSiblingActions: true,
      },
      direct: {
        headingTexts: ['DirectBody'],
      },
      excluded: {
        headingTexts: ['ExcludedOnly'],
        excludeAncestorSelectors: ['div[data-excl="1"]'],
      },
      'empty-headings': {
        headingTexts: [],
      },
    },
  });

  // Two actions with same order -> tests seq tie-break (line 669) + badge/tooltip/icon add & remove
  const a1Clicks = [];
  const a1Orig = reg.registerSectionAction('p1', {
    id: 'a1',
    target: 'before-row',
    label: 'One Original',
    order: 10,
    onClick(payload) {
      a1Clicks.push({ ver: 'orig', payload });
    },
  });
  // Dedup: re-registering same (pluginId, id) replaces existing record without duplicating DOM button
  const a1 = reg.registerSectionAction('p1', {
    id: 'a1',
    target: 'before-row',
    label: 'One',
    icon: '+',
    tooltip: 'Tip 1',
    badge: '2',
    order: 10,
    onClick(payload) {
      a1Clicks.push({ ver: 'dedup', payload });
      throw new Error('CLICK_FAIL');
    },
  });
  // Disposing stale replaced handle must not remove the replacement action
  a1Orig.dispose();
  assert.equal(reg.listSectionActions().filter((x) => x.id === 'a1').length, 1);

  const a2 = reg.registerSectionAction('p1', {
    id: 'a2',
    target: 'before-row',
    label: 'Two',
    order: 10,
    // no onClick -> ERR_SECTION_ACTION_NO_HANDLER
  });
  const a3Clicks = [];
  const a3 = reg.registerSectionAction('p1', {
    id: 'a3',
    target: 'box-row',
    label: 'BoxAct',
    onClick(payload) {
      a3Clicks.push(payload);
      throw 'NON_ERROR_THROW';
    },
  });
  const okClicks = [];
  const aOk = reg.registerSectionAction('p1', {
    id: 'a-ok',
    target: 'box-row',
    label: 'BoxOk',
    order: 5,
    onClick(payload) {
      okClicks.push(payload);
    },
  });
  reg.registerSectionAction('p1', { id: 'a4', target: 'lonely', label: 'L' });
  reg.registerSectionAction('p1', { id: 'a5', target: 'direct', label: 'D' });
  reg.registerSectionAction('p1', { id: 'a6', target: 'excluded', label: 'E' });
  reg.registerSectionAction('p1', { id: 'a7', target: 'empty-headings', label: 'H' });

  // Existing style reused without inserting a duplicate style tag
  assert.equal(head.querySelectorAll(`style[${SECTION_STYLE_ATTR}="1"]`).length, 1);

  // Verify before-row mount placement, shield attrs, button attrs, dedup (2 buttons not 3), and seq tie-break order (a1 before a2)
  const beforeGroup = rowBefore.querySelector(`[${SECTION_GROUP_ATTR}="before-row"]`);
  assert.ok(beforeGroup);
  assert.equal(beforeGroup.getAttribute('translate'), 'no');
  assert.equal(beforeGroup.getAttribute('data-sec-extra'), 'true');
  assert.ok(rowBefore.childNodes.indexOf(beforeGroup) < rowBefore.childNodes.indexOf(beforeBtn));
  assert.equal(beforeGroup.childNodes.length, 2);
  assert.equal(beforeGroup.childNodes[0].getAttribute(SECTION_BTN_ATTR), 'p1:a1');
  assert.equal(beforeGroup.childNodes[1].getAttribute(SECTION_BTN_ATTR), 'p1:a2');

  const btnA1 = beforeGroup.childNodes[0];
  assert.equal(btnA1.getAttribute('data-addon-host-owner'), 'p1');
  assert.equal(btnA1.getAttribute('data-addon-host-section-target'), 'before-row');
  assert.equal(btnA1.getAttribute('data-sec-extra'), 'true');
  assert.equal(btnA1.getAttribute('title'), 'Tip 1');
  assert.equal(btnA1.querySelector('.ag-sec-act-icon').textContent, '+');
  assert.equal(btnA1.querySelector('.ag-sec-act-label').textContent, 'One');
  assert.equal(btnA1.querySelector('.ag-sec-act-badge').textContent, '2');

  // Verify box-row mount inside actionsDiv with numeric order sorting (a-ok order:5 before a3 default order:100)
  const boxGroup = actionsDiv.querySelector(`[${SECTION_GROUP_ATTR}="box-row"]`);
  assert.ok(boxGroup);
  assert.equal(boxGroup.childNodes.length, 2);
  assert.equal(boxGroup.childNodes[0].getAttribute(SECTION_BTN_ATTR), 'p1:a-ok');
  assert.equal(boxGroup.childNodes[1].getAttribute(SECTION_BTN_ATTR), 'p1:a3');

  // Verify null-mount targets did not inject any section groups
  assert.equal(rowLonely.querySelector(`[${SECTION_GROUP_ATTR}="lonely"]`), null);
  assert.equal(exclWrap.querySelector(`[${SECTION_GROUP_ATTR}="excluded"]`), null);
  assert.equal(body.querySelector(`[${SECTION_GROUP_ATTR}="direct"]`), null);
  assert.equal(body.querySelector(`[${SECTION_GROUP_ATTR}="empty-headings"]`), null);

  // Verify click invocation count, untrusted guard, modifier args, and error isolation
  const okBtn = boxGroup.childNodes[0];
  okBtn.dispatchEvent({ type: 'click', isTrusted: false, shiftKey: true });
  assert.equal(okClicks.length, 0);
  okBtn.dispatchEvent({ type: 'click', isTrusted: true, shiftKey: true, ctrlKey: false, metaKey: true, altKey: false });
  assert.equal(okClicks.length, 1);
  assert.equal(okClicks[0].pluginId, 'p1');
  assert.equal(okClicks[0].actionId, 'a-ok');
  assert.equal(okClicks[0].target, 'box-row');
  assert.equal(okClicks[0].shiftKey, true);
  assert.equal(okClicks[0].ctrlKey, false);
  assert.equal(okClicks[0].metaKey, true);
  assert.equal(okClicks[0].altKey, false);
  assert.equal(okClicks[0].anchorEl === okBtn, true);

  // Invoke handler error paths (isolated without breaking subsequent working actions)
  const inv1 = reg.invokeSectionAction('p1', 'a1', { altKey: true });
  assert.equal(inv1.ok, false);
  assert.equal(inv1.reason, 'ERR_SECTION_ACTION_CLICK_FAILED');
  assert.equal(a1Clicks.length, 1);
  assert.equal(a1Clicks[0].ver, 'dedup');
  assert.equal(a1Clicks[0].payload.altKey, true);

  const inv2 = reg.invokeSectionAction('p1', 'a2');
  assert.equal(inv2.ok, false);
  assert.equal(inv2.reason, 'ERR_SECTION_ACTION_NO_HANDLER');

  const inv3 = reg.invokeSectionAction('p1', 'a3', { ctrlKey: true });
  assert.equal(inv3.ok, false);
  assert.equal(inv3.reason, 'ERR_SECTION_ACTION_CLICK_FAILED');
  assert.equal(a3Clicks.length, 1);
  assert.equal(a3Clicks[0].ctrlKey, true);

  // Confirm working action remains unaffected after throwing handlers
  assert.equal(reg.invokeSectionAction('p1', 'a-ok').ok, true);
  assert.equal(okClicks.length, 2);

  // Update order & clear tooltip/icon/badge + verify DOM reorder and attribute mutations
  a2.update({ order: 1, label: 'Two First', icon: '!', tooltip: 'T2', badge: '9' });
  assert.equal(beforeGroup.childNodes[0].getAttribute(SECTION_BTN_ATTR), 'p1:a2');
  assert.equal(beforeGroup.childNodes[1].getAttribute(SECTION_BTN_ATTR), 'p1:a1');
  const btnA2 = beforeGroup.childNodes[0];
  assert.equal(btnA2.querySelector('.ag-sec-act-label').textContent, 'Two First');
  assert.equal(btnA2.querySelector('.ag-sec-act-icon').textContent, '!');
  assert.equal(btnA2.getAttribute('title'), 'T2');
  assert.equal(btnA2.querySelector('.ag-sec-act-badge').textContent, '9');

  a1.update({ icon: '', tooltip: '', badge: null });
  assert.equal(btnA1.querySelector('.ag-sec-act-icon'), null);
  assert.equal(btnA1.querySelector('.ag-sec-act-badge'), null);
  assert.equal(btnA1.getAttribute('title'), null);

  // Trigger mutation on non-owned node to start syncTimer, then dispose immediately to clear syncTimer (lines 526-529)
  assert.ok(moList.length >= 1);
  assert.ok(moList[0].observeCount >= 1);
  moList[0].cb([{ target: preStyle }]); // owned -> ignored
  moList[0].cb([{ target: body }]); // external -> schedules syncTimer

  // Detach rowBefore from body so mounted group becomes stale -> re-sync removes stale group (lines 682-686)
  body.removeChild(rowBefore);
  reg.syncDomNow();
  assert.equal(rowBefore.querySelector(`[${SECTION_GROUP_ATTR}="before-row"]`), null);

  // Teardown cleanup: per-action dispose + idempotency + post-dispose update no-op + full registry dispose
  a1.dispose();
  assert.equal(reg.invokeSectionAction('p1', 'a1').ok, false);
  a1.dispose();
  a1.update({ label: 'AfterDispose' });
  assert.equal(reg.listSectionActions().some((x) => x.id === 'a1'), false);

  aOk.dispose();
  assert.equal(boxGroup.childNodes.length, 1);
  assert.equal(boxGroup.childNodes[0].getAttribute(SECTION_BTN_ATTR), 'p1:a3');

  reg.dispose();
  assert.equal(actionsDiv.querySelector(`[${SECTION_GROUP_ATTR}="box-row"]`), null);
  assert.equal(reg.listSectionActions().length, 0);
  assert.equal(reg.invokeSectionAction('p1', 'a3').ok, false);
  assert.ok(moList[0].disconnectCount >= 1);
  reg.dispose();

  // Separate registry where observer.observe throws (lines 552-554) and querySelectorAll throws (lines 350-351)
  const domErr = createFullMockDom();
  let throwMoObsAttempts = 0;
  let throwMoDisconnects = 0;
  domErr.win.MutationObserver = class ThrowMO {
    observe() {
      throwMoObsAttempts += 1;
      throw new Error('OBS_FAIL');
    }
    disconnect() {
      throwMoDisconnects += 1;
    }
  };
  domErr.body.querySelectorAll = () => {
    throw new Error('QSA_FAIL');
  };
  const regErr = createSectionActionRegistry(domErr.doc, domErr.win, {
    uiSectionTargets: { t1: { headingTexts: ['Foo'] } },
  });
  const xHandle = regErr.registerSectionAction('p1', { id: 'x1', target: 't1', label: 'X' });
  assert.equal(xHandle.id, 'x1');
  assert.equal(throwMoObsAttempts, 1);
  assert.equal(regErr.listSectionActions().length, 1);
  assert.equal(regErr.listSectionActions()[0].mounted, false);
  regErr.dispose();
  assert.equal(regErr.listSectionActions().length, 0);
  assert.equal(throwMoDisconnects, 0);
});

// ============================================================================
// 11. context-v3.js
// ============================================================================
test('TC-COV95-REN-02: context-v3 covers layoutModes, remote bridge secrets persistence, mountCanvas tokens, overlay LIFO/cancel/outside-click/panel, dom & ui guards', async () => {
  const { doc, win, head, body } = createFullMockDom({ withShadow: true });

  // Pre-seed backdrop style so ensureModalBackdropStyle hits existing-element branch (lines 84-87)
  const existingBackdrop = doc.createElement('style');
  existingBackdrop.setAttribute('data-addon-host-v3-backdrop', '1');
  head.appendChild(existingBackdrop);

  const styleManager = createStyleManager(doc);
  const slotManager = createSlotManager(doc, { styleManager });
  const surfaceGeometry = createSurfaceGeometry(doc, win);
  const placementEngine = createPlacementEngine(doc, win, { surfaceGeometry });
  const regionObserver = createRegionObserver(doc, win);
  const themeAndI18n = createThemeAndI18n(doc, win);
  const toastManager = createToastAndDialogManager(doc, win, { themeAndI18n });
  const serviceBus = createServiceBus();
  const eventBus = createEventBus();
  const storageV3 = createStorageV3(win);
  const statusItemRegistry = createStatusItemRegistry(doc, win, { serviceBus, themeAndI18n });
  const settingsPageCoordinator = createSettingsPageCoordinator();

  let bridgeStatusMode = 'connected';
  const hostBridge = {
    getRemoteBridgeStatus() {
      if (bridgeStatusMode === 'throw') throw new Error('STATUS_ERR');
      return { connected: bridgeStatusMode === 'connected' };
    },
    setPortalClaim() {
      throw new Error('PORTAL_CLAIM_ERR');
    },
    netFetch: async () => ({ ok: true, status: 200 }),
    secretsSet: async () => ({ ok: true }),
    secretsGet: async () => ({ ok: true, exists: true, value: 'sec' }),
    secretsHas: async () => ({ ok: true, exists: true }),
    secretsDelete: async () => ({ ok: true, deleted: true }),
    secretsList: async () => ({ ok: false }),
  };

  const disposers = [];
  let active = true;
  const ctx = createAddonContextV3({
    doc,
    win,
    surface: 'remote-web',
    hostBridge,
    extraNoTranslateAttributes: ['data-v3-nt'],
    pluginMeta: {
      pluginId: 'v3-full',
      displayName: 'V3 Full',
      version: '1.0.0',
      trustLevel: 'trusted',
      uiSlots: [{ slotId: 'canvas-1', slot: 'overlay', shadow: true }],
      permissions: {
        net: { httpsHosts: ['example.com'], localLoopback: ['127.0.0.1:8080'] },
        secrets: { allowRead: true },
        dom: { anchors: ['body'] },
      },
    },
    styleManager,
    slotManager,
    surfaceGeometry,
    placementEngine,
    regionObserver,
    themeAndI18n,
    toastManager,
    statusItemRegistry,
    sectionActionRegistry: null, // tests ERR_SECTION_ACTIONS_UNAVAILABLE
    settingsPageCoordinator,
    serviceBus,
    eventBus,
    storageV3,
    registerCommand: () => ({ dispose() {} }),
    listCommands: () => [],
    invokeCommand: () => null,
    isElementInsideIgnored: () => false,
    assertActive: () => {
      if (!active) throw new Error('DISPOSED');
    },
    addDisposer: (fn) => disposers.push(fn),
    disposeSelf: () => {
      active = false;
      for (const d of disposers.slice()) d();
    },
    runSafe: (fn) => fn(),
    addManagedListener: () => () => {},
  });

  // Layout modes: mobile / compact / desktop
  win.innerWidth = 500;
  assert.equal(ctx.env.layoutMode, 'mobile');
  win.innerWidth = 900;
  assert.equal(ctx.env.layoutMode, 'compact');
  win.innerWidth = 1400;
  assert.equal(ctx.env.layoutMode, 'desktop');

  // Remote host bridge status & secretsPersistence branches
  assert.equal(ctx.env.capabilities.secretsPersistence, 'remote-bridge');
  assert.equal(ctx.secrets.getPersistenceMode(), 'remote-bridge');
  bridgeStatusMode = 'disconnected';
  assert.equal(ctx.env.capabilities.secretsPersistence, 'session-memory');
  bridgeStatusMode = 'throw';
  assert.equal(ctx.env.capabilities.hasRemoteHostBridge, false);
  assert.deepEqual(await ctx.secrets.keys(), []);
  assert.equal(await ctx.secrets.get('k'), 'sec');

  // Section actions unavailable error
  assert.throws(() => ctx.ui.registerSectionAction({ id: 'a', target: 't', label: 'L' }), /ERR_SECTION_ACTIONS_UNAVAILABLE/);

  // ui.confirm & ui.prompt via context-v3
  const cP = ctx.ui.confirm('Proceed?');
  const cDlg = body.querySelector('dialog[data-addon-host-modal-dialog="1"]');
  assert.equal(cDlg.firstChild.shadowRoot, null, 'confirm dialog shadowRoot must be closed');
  doc._getShadowRoot(cDlg.firstChild).querySelector('[data-ag-dialog-confirm="1"]').dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(await cP, true);

  const pP = ctx.ui.prompt('Value?');
  const pDlg = body.querySelector('dialog[data-addon-host-modal-dialog="1"]');
  assert.equal(pDlg.firstChild.shadowRoot, null, 'prompt dialog shadowRoot must be closed');
  doc._getShadowRoot(pDlg.firstChild).querySelector('[data-ag-dialog-cancel="1"]').dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(await pP, null);

  // mountCanvas injects --ag-* token style into shadowRoot
  const canvasSlot = ctx.ui.mountCanvas('canvas-1', { container: body });
  assert.ok(canvasSlot);
  const canvasRoot = canvasSlot.shadowRoot || canvasSlot.getRootNode();
  assert.ok(canvasRoot && canvasRoot.querySelector('[data-addon-host-tokens="1"]'));

  // dom namespace methods
  const obsHandle = ctx.dom.observeRegion('body', () => {});
  obsHandle.disconnect();
  assert.equal(ctx.dom.isElementInsideIgnored(body), false);
  assert.equal(ctx.dom.unmountSlot('canvas-1'), true);
  const remounted = ctx.dom.mountSlot('canvas-1', { container: body });
  assert.ok(remounted);
  assert.equal(ctx.dom.unmountSlot('canvas-1'), true);

  // Overlays: openModal (schema-driven + getTitle + locale change + cancel), openPanel, openPopup (outside click), LIFO non-top close
  let prevFocused = 0;
  doc.activeElement = {
    focus() {
      prevFocused += 1;
    },
  };
  let titleCount = 0;
  const modalOv = ctx.ui.openModal({
    getTitle: () => `Title ${++titleCount}`,
    tree: { type: 'stack', id: 's', children: [{ type: 'text', id: 'tx', text: 'Hi' }] },
    state: { a: 1 },
  });
  assert.equal(modalOv.element, null);
  const modalDomEl = body.querySelector('dialog[data-addon-host-modal-dialog="1"]');
  assert.ok(modalDomEl);
  assert.equal(modalDomEl.getAttribute('data-v3-nt'), 'true');
  assert.ok(modalOv.getPlacement());
  assert.equal(Object.getPrototypeOf(modalOv.getState()), null);
  assert.deepEqual({ ...modalOv.getState() }, { a: 1 });
  assert.equal(modalOv.getElementById('tx'), null);
  modalOv.update({ type: 'stack', id: 's', children: [{ type: 'text', id: 'tx', text: 'Updated' }] }, { a: 2 });
  themeAndI18n.setLocale('ko');

  const panelOv = ctx.ui.openPanel({ title: 'Side Panel' });
  assert.equal(panelOv.kind, 'panel');

  // Close modalOv FIRST (not top of v3EscapeStack -> tests removeFromEscapeStack shift lines 106-108!)
  modalDomEl.dispatchEvent({ type: 'cancel', isTrusted: true, preventDefault() {} });
  assert.ok(prevFocused >= 1);

  // Open popup with outside click & anchorEl -> inside overlay / inside anchor stays open, outside closes
  const popAnchor = doc.createElement('button');
  body.appendChild(popAnchor);
  const popOv = ctx.ui.openPopup({
    title: 'Anchor Pop',
    placement: { zone: 'anchor', anchorEl: popAnchor },
    closeOnOutsideClick: true,
  });
  doc.dispatchEvent({ type: 'pointerdown', target: popOv.element, isTrusted: true, composedPath: () => [popOv.element] });
  doc.dispatchEvent({ type: 'pointerdown', target: popAnchor, isTrusted: true, composedPath: () => [popAnchor] });
  const outsideNode = doc.createElement('div');
  doc.dispatchEvent({ type: 'pointerdown', target: outsideNode, isTrusted: true, composedPath: () => [outsideNode] });
  popOv.close();

  // Leave panelOv open and dispose context -> exercises activeOverlays disposer loop (lines 254-260)
  ctx.lifecycle.dispose();
  themeAndI18n.dispose();
});

// ============================================================================
// 12. kernel.js
// ============================================================================
test('TC-COV95-REN-03: kernel covers grid merge CSS, pre-boot guards, deepFreezeClone arrays/cycles, sanitizeJsonPayload, portal claims, Tier-3 modal, re-entrant dispose, and config/settings errors', async () => {
  // Grid merge selector validation & CSS generation
  assert.equal(isSafeGridMergeSelector(123), false);
  assert.equal(isSafeGridMergeSelector(''), false);
  assert.equal(isSafeGridMergeSelector('a'.repeat(257)), false);
  assert.equal(isSafeGridMergeSelector('.a { color: red }'), false);
  assert.equal(buildUiGridMergeCss(null), '');
  const gridCss = buildUiGridMergeCss([
    null,
    [],
    { section: '', secondary: '.b' },
    { section: '.sec', secondary: '.alt', wrapperSelector: '@bad', gridSelector: '.g' },
    {
      section: '.sec',
      secondary: '.alt',
      wrapperSelector: '.wrap',
      gridSelector: '.grid',
      minWidthPx: 800,
      columns: 3,
      gapPx: 12,
      headerGapPx: 6,
    },
  ]);
  assert.ok(gridCss.includes('repeat(3, minmax(0, 1fr))'));
  assert.ok(gridCss.includes('gap: 12px'));

  const domG = createFullMockDom();
  assert.equal(applyUiGridMerges(domG.doc, [{ section: '.s', secondary: '.t' }]), true);
  // Second call updates existing style element
  assert.equal(applyUiGridMerges(domG.doc, [{ section: '.s2', secondary: '.t2' }]), true);
  assert.equal(applyUiGridMerges({ createElement: () => ({}) }, [{ section: '.s', secondary: '.t' }]), false);

  // Pre-boot kernel API guards (lines 545-547, 959-961, 1046-1048, 1103-1105, 1127-1165)
  const { doc, win, body } = createFullMockDom({ withShadow: true });
  const preKernel = createRendererKernel(doc, win);
  assert.throws(() => preKernel.createPluginHandle({ pluginId: 'p1' }), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.pushPluginSettings('p1', {}), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.selectSettingsTab('p1', 't1'), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.emitHostEvent('ev', {}), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.listSettingsTabs(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.listSettingsPages(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.openSettingsPage('p1', 'pg'), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.listStatusItems(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.invokeStatusItem('p1', 'st'), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.listSectionActions(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.invokeSectionAction('p1', 'sa'), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.syncSectionActions(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.getHostLocale(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.setHostLocale('ko'), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.getSurfaceBounds(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.getActiveSurface(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => preKernel.listSurfaces(), /ERR_FORBIDDEN_HOST_TOKEN/);

  // Boot WITHOUT hostToken must fail closed; boot WITHOUT hostBridge (with valid token) tests unavailable configBridge / saveSettings branches
  const kNoBridge = createRendererKernel(doc, win);
  assert.equal(kNoBridge.boot({ docGenId: 0 }).reason, 'ERR_INVALID_HOST_TOKEN');
  const nbTok = 'no-bridge-test-token-0123456789';
  assert.equal(kNoBridge.boot({ docGenId: 0, hostToken: nbTok }).ok, true);
  const hNoBridge = kNoBridge.createPluginHandle({
    pluginId: 'p-nb',
    apiVersion: 3,
    trustLevel: 'trusted',
    hasSettingsBridge: true,
    hasConfigBridge: true,
    configScopes: [{ scopeId: 'rw', access: 'rw' }],
    uiSlots: [{ slotId: 's1', slot: 'overlay' }],
  }, nbTok);
  await assert.rejects(() => hNoBridge.configBridge.read(''), /ERR_INVALID_CONFIG_SCOPE_ID/);
  await assert.rejects(() => hNoBridge.configBridge.read('rw'), /ERR_CONFIG_BRIDGE_UNAVAILABLE/);
  await assert.rejects(() => hNoBridge.configBridge.write('rw', { a: 1 }), /ERR_CONFIG_BRIDGE_UNAVAILABLE/);
  await assert.rejects(() => hNoBridge.settingsBridge.saveSettings({ a: 1 }), /ERR_SETTINGS_SAVE_UNAVAILABLE/);
  assert.throws(() => hNoBridge.settingsBridge.onSettingsChange('not-fn'), /ERR_INVALID_SETTINGS_CALLBACK/);
  const hNoCfg = kNoBridge.createPluginHandle({ pluginId: 'p-nocfg', apiVersion: 3, trustLevel: 'trusted' }, nbTok);
  assert.equal(hNoCfg.configBridge, undefined);
  kNoBridge.disposePlugin('p-nb', nbTok);
  kNoBridge.disposePlugin('p-nocfg', nbTok);

  // Boot WITH hostBridge: throwing setPortalClaim / setHostLocale / reportError, >200 error cap, deepFreezeClone array/cycle, sanitizeJsonPayload array/cycle
  let portalClaimAttempted = 0;
  const k = createRendererKernel(doc, win);
  const tok = '0123456789abcdef-token';
  const bootRes = k.boot({
    docGenId: 2,
    hostToken: tok,
    surface: 'desktop',
    hostBridge: {
      docGenId: 2,
      setPortalClaim() {
        portalClaimAttempted += 1;
        throw new Error('PORTAL_ERR');
      },
      setHostLocale() {
        throw new Error('LOCALE_ERR');
      },
      saveSettings: async () => ({ ok: false, reason: 'CUSTOM_SAVE_FAIL' }),
      reportError() {
        throw new Error('REPORT_ERR');
      },
      ping: async () => ({ ok: true }),
    },
  });
  assert.equal(bootRes.ok, true);
  k.setHostLocale('ko', tok);

  // Trigger >200 recorded errors to hit ring-buffer shift (line 300)
  for (let i = 0; i < 205; i += 1) {
    k.reportPluginError('p-err', `e${i}`, tok);
  }
  assert.equal(k.getErrors(tok).length, 200);

  // deepFreezeClone with array, cycle, and forbidden key
  const cyclicSnap = { arr: [1, { nested: true }] };
  Object.defineProperty(cyclicSnap, '__proto__', { value: { evil: 1 }, enumerable: true });
  cyclicSnap.self = cyclicSnap;

  const v3h = k.createPluginHandle(
    {
      pluginId: 'p-v2',
      apiVersion: 3,
      trustLevel: 'trusted',
      hasSettingsBridge: true,
      permissions: { ui: { overlays: true }, dom: { anchors: ['body'] } },
      uiSlots: [
        { slotId: 'm1', slot: 'modal' },
        { slotId: 'sl1', slot: 'overlay' },
      ],
    },
    tok,
    cyclicSnap
  );
  assert.equal(Array.isArray(v3h.settingsBridge.getSettings().arr), true);
  assert.equal(v3h.settingsBridge.getSettings().self, v3h.settingsBridge.getSettings());

  // Trigger v3 overlay -> onPortalClaimChange
  const m = v3h.ui.openModal({ title: 'Modal Claim Test' });
  assert.ok(portalClaimAttempted >= 1);
  m.close();

  // V3 unmountSlot & observeRegion & registerCommand unregister/dispose
  v3h.dom.mountSlot('sl1', { container: body });
  assert.equal(v3h.dom.unmountSlot('sl1'), true);
  const rObs = v3h.dom.observeRegion('body', () => {});
  rObs.disconnect();
  const cmd1 = v3h.ui.registerCommand('c1', { run: () => 1 });
  cmd1.unregister();
  const cmd2 = v3h.ui.registerCommand('c2', { run: () => 2 });
  cmd2.dispose();
  assert.throws(() => v3h.ui.registerCommand('', {}), /ERR_INVALID_ACTION_ID/);

  // sanitizeJsonPayload: cyclic object -> ERR_SETTINGS_INVALID_JSON, array with undefined/fn/Infinity -> sanitized + saveSettings failure DTO
  const cycSave = {};
  cycSave.self = cycSave;
  await assert.rejects(() => v3h.settingsBridge.saveSettings(cycSave), /ERR_SETTINGS_INVALID_JSON/);
  const saveFailRes = await v3h.settingsBridge.saveSettings({ list: [1, undefined, () => {}, Infinity], ok: true });
  assert.equal(saveFailRes.ok, false);
  assert.equal(saveFailRes.reason, 'CUSTOM_SAVE_FAIL');

  // Re-entrant dispose + throwing onDispose
  v3h.lifecycle.onDispose(() => {
    k.disposePlugin('p-v2', tok); // re-entrant!
    throw new Error('DISPOSE_BOOM');
  });
  k.disposePlugin('p-v2', tok);

  // Tier-3 canvas settings page opening via kernel + runStagedModuleBundle non-function runner
  const staged = k.stagePluginHandle(
    { pluginId: 'p-v3', sourceSchemaVersion: 4, trustLevel: 'trusted' },
    tok
  );
  const runBad = k.runStagedModuleBundle(staged.runNonce, 'not-a-fn', 'index.js');
  assert.equal(runBad.ok, false);
  assert.equal(runBad.error, 'ERR_PLUGIN_RUNNER_REQUIRED');

  const v3Ctx = k.createPluginHandle({ pluginId: 'p-v3-pg', sourceSchemaVersion: 3, trustLevel: 'trusted' }, tok);
  let canvasRendered = false;
  v3Ctx.ui.registerSettingsPage({
    id: 'canvas-pg',
    title: 'Canvas Page',
    render() {
      canvasRendered = true;
    },
  });
  const openPgRes = k.openSettingsPage('p-v3-pg', 'canvas-pg', tok);
  assert.equal(openPgRes.ok, true);
  assert.equal(canvasRendered, true);
  k.disposePlugin('p-v3-pg', tok);
});

// ============================================================================
// 13. host-settings-ui.js
// ============================================================================
test('TC-COV95-REN-04: host-settings-ui covers sidebar discovery, all remote reasons/statuses, clipboard fallback, bridge error/throw paths, extra pages, inline panes, MO & dispose timers', async (t) => {
  const { doc, win, body, makeEl, makeTextNode } = createFullMockDom({ withShadow: true });

  // Build realistic 2-pane Settings modal DOM:
  // outerWrap -> [sidebarCol, skipHeader, contentPane]
  const modalRoot = makeEl('div');
  const sidebarCol = makeEl('div');
  sidebarCol.setMockRect({ left: 0, top: 0, width: 220, height: 600, right: 220, bottom: 600 });

  const navGeneral = makeEl('div');
  navGeneral.appendChild(makeTextNode('General'));
  const navAccount = makeEl('button');
  navAccount.setAttribute('id', 'acc-btn');
  const innerAccBtn = makeEl('button');
  innerAccBtn.setAttribute('id', 'inner-acc');
  innerAccBtn.appendChild(makeTextNode('Account', { includeNodeValue: false })); // tests textNode without nodeValue (line 1075!)
  navAccount.appendChild(innerAccBtn);

  // Peer addon nav item immediately after Account + trailing native item (so insertBefore is used!)
  const peerNav = makeEl('div');
  peerNav.setAttribute('data-addon-host-owner', 'peer-addon');
  peerNav.appendChild(makeTextNode('Peer Item'));
  const trailingNav = makeEl('div');
  trailingNav.appendChild(makeTextNode('About'));

  sidebarCol.appendChild(navGeneral);
  sidebarCol.appendChild(navAccount);
  sidebarCol.appendChild(peerNav);
  sidebarCol.appendChild(trailingNav);

  // Sibling header that must be skipped by viableList filter (lines 1342-1344)
  const skipHeader = makeEl('header');
  skipHeader.setMockRect({ left: 220, top: 0, width: 600, height: 40, right: 820, bottom: 40 });

  // Right-hand content pane with a wrapped close button + a small non-close button + native content
  const contentPane = makeEl('div');
  contentPane.setMockRect({ left: 230, top: 0, width: 650, height: 600, right: 880, bottom: 600 });

  const closeWrap = makeEl('div');
  closeWrap.setMockRect({ left: 840, top: 10, width: 32, height: 32, right: 872, bottom: 42 });
  const closeInnerBtn = makeEl('button');
  closeInnerBtn.setAttribute('aria-label', 'Close');
  closeInnerBtn.setMockRect({ left: 840, top: 10, width: 32, height: 32, right: 872, bottom: 42 });
  closeWrap.appendChild(closeInnerBtn);

  const nonCloseBtn = makeEl('button');
  nonCloseBtn.textContent = 'Save';
  nonCloseBtn.setMockRect({ left: 300, top: 300, width: 80, height: 30, right: 380, bottom: 330 });

  const nativeContent = makeEl('div');
  nativeContent.textContent = 'Native Settings Content';
  contentPane.appendChild(closeWrap);
  contentPane.appendChild(nonCloseBtn);
  contentPane.appendChild(nativeContent);

  modalRoot.appendChild(sidebarCol);
  modalRoot.appendChild(skipHeader);
  modalRoot.appendChild(contentPane);
  body.appendChild(modalRoot);

  // getComputedStyle throws on navAccount (lines 1044-1045, 2770-2772), returns visible bg on navGeneral
  win.getComputedStyle = (el) => {
    if (el === navAccount) throw new Error('CS_THROW');
    if (el === navGeneral) return { backgroundColor: 'rgba(255, 255, 255, 0.12)', color: '#ffffff' };
    return { backgroundColor: 'transparent', color: '#aaaaaa' };
  };

  // localStorage write throws -> exercises writeStoredLanguage catch (line 976)
  win.localStorage = {
    getItem() {
      throw new Error('LS_GET_ERR');
    },
    setItem() {
      throw new Error('LS_SET_ERR');
    },
  };
  win.navigator = {
    languages: ['en-US'],
    clipboard: {
      writeText: async () => {
        throw new Error('CLIP_DENIED');
      },
    },
  };
  let execCopyCalls = 0;
  let execCopyShouldThrow = false;
  doc.execCommand = (cmd) => {
    if (cmd === 'copy') {
      execCopyCalls += 1;
      if (execCopyShouldThrow) throw new Error('EXEC_FAIL');
      return true;
    }
    return false;
  };

  // Control hostBridge responses to hit every error, throw, and success branch
  let adminMode = 'ok';
  let configBridgeMode = 'fail';
  let rotateMode = 'fail';
  let rebuildMode = 'fail';
  let toggleMode = 'fail';

  const makeFullState = (extra = {}) => ({
    ok: true,
    host: { version: '3.3.9', buildSha8: 'abcd1234' },
    addons: [
      {
        pluginId: 'p-act',
        displayName: 'Active Addon',
        version: '1.0.0',
        desktopStatus: 'active',
        trustLevel: 'trusted',
        trustApproved: true,
        capabilities: ['renderer', 'mainHook'],
        hasSettingsBridge: true,
        hasConfigBridge: true,
        remoteToggleable: true,
        remoteEnabled: false,
      },
      {
        pluginId: 'p-dis',
        desktopStatus: 'disabled',
        trustLevel: 'trusted',
        trustApproved: false,
        remoteToggleable: false,
        remoteBlockedReason: 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE',
      },
      {
        pluginId: 'p-rej',
        desktopStatus: 'rejected',
        trustLevel: 'restricted',
        remoteToggleable: false,
        remoteBlockedReason: 'DISABLED_IN_CONFIG',
      },
      {
        pluginId: 'p-fail',
        desktopStatus: 'failed',
        trustLevel: 'restricted',
        remoteToggleable: false,
        remoteBlockedReason: 'ERR_TRUST_HASH_MISMATCH',
      },
      {
        pluginId: 'p-pend',
        desktopStatus: 'pending',
        trustLevel: 'restricted',
        remoteToggleable: false,
        remoteBlockedReason: 'ERR_REMOTE_PROFILE_UNCONFIGURED',
      },
      {
        pluginId: 'p-unk',
        desktopStatus: 'active',
        trustLevel: 'restricted',
        remoteToggleable: false,
        remoteBlockedReason: 'SOME_OTHER_REASON',
      },
    ],
    remoteBridge: {
      enabled: true,
      running: true,
      bindHost: '127.0.0.1',
      port: 19384,
      listeningPort: 19384,
      publicUrl: 'https://bridge.example',
      hasPairingCode: true,
      connectUrl: 'https://bridge.example/connect',
      tokenHint: '****1234',
      error: 'Previous warning',
    },
    remoteBundle: {
      built: true,
      needsRebuild: true,
      buildSha8: '11223344',
      buildCommand: 'extenra --build-remote',
      hasUserscript: true,
      userscriptPath: '/tmp/extenra.user.js',
      serveCommand: 'npx serve',
      hasExtension: true,
      extensionDir: '/tmp/ext-dir',
    },
    ...extra,
  });

  const bridgeCalls = {
    configure: [],
    rotate: 0,
    copyPairing: 0,
    rebuild: 0,
    toggle: [],
  };
  const hostBridge = {
    getHostAdminState: async () => {
      if (adminMode === 'fail') return { ok: false, reason: 'ADMIN_FAIL' };
      if (adminMode === 'throw') throw new Error('ADMIN_THROW');
      if (adminMode === 'minimal') return { ok: true, addons: [] }; // exercises missing summary & remoteBundle defaults (lines 1827-1840)
      return makeFullState();
    },
    configureRemoteBridge: async (patch) => {
      bridgeCalls.configure.push(patch);
      if (configBridgeMode === 'fail') return { ok: false, reason: 'CFG_FAIL' };
      if (configBridgeMode === 'throw') throw new Error('CFG_THROW');
      return { ok: true, state: makeFullState() };
    },
    rotateRemoteBridgeToken: async () => {
      bridgeCalls.rotate += 1;
      if (rotateMode === 'fail') return { ok: false, reason: 'ROT_FAIL' };
      if (rotateMode === 'throw') throw new Error('ROT_THROW');
      return { ok: true, state: makeFullState() };
    },
    copyRemotePairingCode: async () => {
      bridgeCalls.copyPairing += 1;
      return { ok: true, reason: null };
    },
    rebuildRemoteBundle: async () => {
      bridgeCalls.rebuild += 1;
      if (rebuildMode === 'fail') return { ok: false, reason: 'REBUILD_FAIL' };
      if (rebuildMode === 'throw') throw new Error('REBUILD_THROW');
      return { ok: true, buildSha8: 'deadbeef', state: makeFullState() };
    },
    setRemoteAddonPreference: async (pluginId, enabled) => {
      bridgeCalls.toggle.push([pluginId, enabled]);
      if (toggleMode === 'fail') return { ok: false, reason: 'TOG_FAIL' };
      if (toggleMode === 'throw') throw new Error('TOG_THROW');
      return { ok: true, state: makeFullState() };
    },
  };

  // Real settingsPageCoordinator with BOTH an addon-matched page and an extra orphan page (lines 2008-2023)
  const spc = createSettingsPageCoordinator();
  spc.registerSettingsPage(
    { pluginId: 'p-act', displayName: 'Active Addon' },
    {
      id: 'main-pg',
      title: 'Main Settings',
      getTitle: () => 'Dynamic Main',
      schema: { type: 'stack', id: 'pg-root', children: [{ type: 'text', id: 'pg-tx', text: 'Hello' }] },
      state: { x: 1 },
    }
  );
  let canvasMountCount = 0;
  spc.registerSettingsPage(
    { pluginId: 'orphan-plugin', displayName: 'Orphan', trustLevel: 'trusted' },
    {
      id: 'extra-pg',
      title: 'Orphan Extra',
      render() {
        canvasMountCount += 1;
      },
    }
  );

  const themeAndI18n = createThemeAndI18n(doc, win);
  const moInstances = [];
  win.MutationObserver = class FakeSettingsMO {
    constructor(cb) {
      this.cb = cb;
      moInstances.push(this);
    }
    observe() {}
    disconnect() {}
  };

  t.mock.timers.enable({ apis: ['setTimeout'] });
  win.setTimeout = globalThis.setTimeout;
  win.clearTimeout = globalThis.clearTimeout;
  const ui = createHostSettingsUi(doc, win, {
    hostBridge,
    settingsPageCoordinator: spc,
    themeAndI18n,
    extraNoTranslateAttributes: ['data-hsu-nt'],
    settingsUi: {
      anchorGroups: [['General'], ['Account']],
    },
  });
  try {
    assert.equal(ui.start(), true);
    assert.equal(ui.start(), false); // already started
    assert.equal(ui.isMounted(), true);

    // Invalid language returns current
    assert.equal(ui.setLanguage('fr-FR'), 'en');
    assert.equal(ui.setLanguage('ko'), 'ko');
    assert.equal(ui.getLanguage(), 'ko');

    // Open panel -> loads full state
    assert.equal(ui.openPanel(), true);
    await ui.refresh();

    const sr = ui.getClosedShadowRoots()[0];
    assert.ok(sr);

    // Extra orphan settings page rendered in ah-plugin-pages-bar (lines 2008-2023)
    const orphanBtn = sr.querySelector('[data-ah-settings-page="orphan-plugin:extra-pg"]');
    assert.ok(orphanBtn);

    // Bridge form inputs (lines 2087, 2104, 2117)
    const portInput = sr.querySelector('[data-ah-bridge-port="1"]');
    portInput.value = '19999';
    portInput.dispatchEvent({ type: 'input', isTrusted: true });
    const bindSelect = sr.querySelector('[data-ah-bridge-bind="1"]');
    bindSelect.value = '0.0.0.0';
    bindSelect.dispatchEvent({ type: 'change', isTrusted: true });
    const pubInput = sr.querySelector('[data-ah-bridge-public-url="1"]');
    pubInput.value = 'https://new.example';
    pubInput.dispatchEvent({ type: 'input', isTrusted: true });

    // Copy pairing code -> Main IPC copyRemotePairingCode (SECURITY)
    const copyPairBtn = sr.querySelector('[data-ah-bridge-copy-pairing="1"]');
    copyPairBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(bridgeCalls.copyPairing, 1);

    // Copy userscript path -> clipboard throws -> fails closed without calling deprecated execCommand('copy')
    const copyUserBtn = sr.querySelector('[data-ah-action="copy-userscript-path"]');
    const prevCopyUserLabel = copyUserBtn.textContent;
    copyUserBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(execCopyCalls, 0, 'Deprecated document.execCommand must never be invoked');
    assert.notEqual(copyUserBtn.textContent, prevCopyUserLabel);

    // Copy command with clipboard throwing -> copyFailed branch without execCommand
    execCopyShouldThrow = true;
    const copyCmdBtn = sr.querySelector('[data-ah-action="copy-command"]');
    const prevCopyCmdLabel = copyCmdBtn.textContent;
    copyCmdBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(execCopyCalls, 0);
    assert.notEqual(copyCmdBtn.textContent, prevCopyCmdLabel);
    execCopyShouldThrow = false;

    // Exercise hostBridge.writeClipboardText success & rejection paths
    let hostClipCalls = 0;
    hostBridge.writeClipboardText = async () => {
      hostClipCalls += 1;
      if (hostClipCalls === 1) return { ok: true };
      throw new Error('bridge clipboard denied');
    };
    copyCmdBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await Promise.resolve();
    await Promise.resolve();
    copyCmdBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(hostClipCalls, 2);
    delete hostBridge.writeClipboardText;

    // Exercise live theme mode sync observer (dark -> light) on mounted host-settings-ui
    doc.body.className = 'theme-light light';
    for (const mo of moInstances) {
      if (typeof mo.cb === 'function') mo.cb([]);
    }
    doc.body.className = 'theme-dark dark';
    for (const mo of moInstances) {
      if (typeof mo.cb === 'function') mo.cb([]);
    }

    const getBridgeErrorBanner = () => {
      const card = sr.querySelector('[data-ah-section="remote-bridge"]');
      return card ? card.querySelector('.ah-banner--error') : null;
    };
    const getActionErrorBanner = () => {
      const bridgeErr = getBridgeErrorBanner();
      return sr.querySelectorAll('.ah-banner--error').find((el) => el !== bridgeErr) || null;
    };
    const initialBridgeErr = getBridgeErrorBanner();
    assert.ok(initialBridgeErr, 'Sanitized bridge error banner must be rendered');
    assert.equal(initialBridgeErr.textContent, '원격 호스트 브리지 설정 저장에 실패했습니다.');
    assert.equal(sr.querySelectorAll('[role="alert"]').some((el) => el.textContent.includes('Previous warning')), false);

    // Exercise failure, throw, and success for configureRemoteBridge, rotateRemoteBridgeToken, rebuildRemoteBundle, setRemoteAddonPreference
    const saveBridgeBtn = sr.querySelector('[data-ah-bridge-save="1"]');
    saveBridgeBtn.dispatchEvent({ type: 'click', isTrusted: true }); // fail
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.configure.length, 1);
    assert.equal(Object.getPrototypeOf(bridgeCalls.configure[0]), null);
    assert.deepEqual({ ...bridgeCalls.configure[0] }, {
      enabled: true,
      bindHost: '0.0.0.0',
      port: 19999,
      publicUrl: 'https://new.example',
    });
    assert.equal(getActionErrorBanner().textContent, '원격 호스트 브리지 설정 저장에 실패했습니다.');
    assert.equal(getActionErrorBanner().textContent.includes('CFG_FAIL'), false);

    configBridgeMode = 'throw';
    sr.querySelector('[data-ah-bridge-toggle="1"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.configure.length, 2);
    assert.equal(bridgeCalls.configure[1].enabled, false);
    assert.equal(getActionErrorBanner().textContent, '원격 호스트 브리지 설정 저장에 실패했습니다.');
    assert.equal(getActionErrorBanner().textContent.includes('CFG_THROW'), false);

    configBridgeMode = 'ok';
    sr.querySelector('[data-ah-bridge-save="1"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.configure.length, 3);
    assert.equal(Boolean(getActionErrorBanner()), false);
    assert.equal(Boolean(sr.querySelector('.ah-banner--ok')), true);

    // Rotate token fail -> throw -> ok
    sr.querySelector('[data-ah-bridge-rotate-token="1"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.rotate, 1);
    assert.equal(getActionErrorBanner().textContent, '원격 호스트 브리지 설정 저장에 실패했습니다.');
    assert.equal(getActionErrorBanner().textContent.includes('ROT_FAIL'), false);

    rotateMode = 'throw';
    sr.querySelector('[data-ah-bridge-rotate-token="1"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.rotate, 2);
    assert.equal(getActionErrorBanner().textContent, '원격 호스트 브리지 설정 저장에 실패했습니다.');
    assert.equal(getActionErrorBanner().textContent.includes('ROT_THROW'), false);

    rotateMode = 'ok';
    sr.querySelector('[data-ah-bridge-rotate-token="1"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.rotate, 3);
    assert.equal(Boolean(getActionErrorBanner()), false);
    assert.equal(Boolean(sr.querySelector('.ah-banner--ok')), true);

    // Rebuild bundle fail -> throw -> ok
    sr.querySelector('[data-ah-action="rebuild-bundle"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.rebuild, 1);
    assert.equal(getActionErrorBanner().textContent, '원격 웹 번들 빌드에 실패했습니다.');
    assert.equal(getActionErrorBanner().textContent.includes('REBUILD_FAIL'), false);

    rebuildMode = 'throw';
    sr.querySelector('[data-ah-action="rebuild-bundle"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.rebuild, 2);
    assert.equal(getActionErrorBanner().textContent, '원격 웹 번들 빌드에 실패했습니다.');
    assert.equal(getActionErrorBanner().textContent.includes('REBUILD_THROW'), false);

    rebuildMode = 'ok';
    sr.querySelector('[data-ah-action="rebuild-bundle"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.rebuild, 3);
    assert.equal(Boolean(getActionErrorBanner()), false);
    assert.ok(sr.querySelector('.ah-banner--ok').textContent.includes('deadbeef'));

    // Toggle remote addon fail -> throw -> ok
    sr.querySelector('[data-remote-toggle="p-act"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.toggle.length, 1);
    assert.deepEqual(bridgeCalls.toggle[0], ['p-act', true]);
    assert.equal(getActionErrorBanner().textContent, '원격 웹 표시 설정 저장에 실패했습니다.');
    assert.equal(getActionErrorBanner().textContent.includes('TOG_FAIL'), false);

    toggleMode = 'throw';
    sr.querySelector('[data-remote-toggle="p-act"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.toggle.length, 2);
    assert.deepEqual(bridgeCalls.toggle[1], ['p-act', true]);
    assert.equal(getActionErrorBanner().textContent, '원격 웹 표시 설정 저장에 실패했습니다.');
    assert.equal(getActionErrorBanner().textContent.includes('TOG_THROW'), false);

    toggleMode = 'ok';
    sr.querySelector('[data-remote-toggle="p-act"]').dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(r)); });
    assert.equal(bridgeCalls.toggle.length, 3);
    assert.deepEqual(bridgeCalls.toggle[2], ['p-act', true]);
    assert.equal(Boolean(getActionErrorBanner()), false);
    assert.equal(Boolean(sr.querySelector('.ah-banner--ok')), true);

    // Tick mocked timers to fire flashTimer (lines 1585-1589) & copyText restore timer (lines 1620-1624)!
    t.mock.timers.tick(3000);
    assert.equal(Boolean(sr.querySelector('.ah-banner--ok')), false);

    // Refresh fail, throw, and minimal state (lines 1827-1840, 2312-2318)
    adminMode = 'fail';
    assert.equal((await ui.refresh()).ok, false);
    adminMode = 'throw';
    assert.equal((await ui.refresh()).ok, false);
    adminMode = 'minimal';
    assert.equal((await ui.refresh()).ok, true);

    // Open inline schema settings page, test setTitle, update, getState, getElementById, then switch to canvas page (reuses pluginShadowRoot lines 2381-2383!)
    const inlineSchemaHandle = spc.openSettingsPage('p-act', 'main-pg').handle;
    assert.ok(inlineSchemaHandle);
    inlineSchemaHandle.setTitle('Renamed Inline');
    inlineSchemaHandle.update(null, { x: 2 });
    assert.equal(inlineSchemaHandle.getState().x, 2);
    assert.equal(inlineSchemaHandle.getElementById('pg-tx'), null);
    themeAndI18n.setLocale('en'); // updates title via getTitle listener!

    // Clicking navElement / pluginNavElement inside sidebar while open -> ignored by listClickHandler (lines 2795-2803)
    const navEl = ui.getElements().navElement;
    const pNavEls = ui.getElements().pluginNavElements;
    sidebarCol.dispatchEvent({ type: 'click', target: navEl, isTrusted: true });
    if (pNavEls[0]) sidebarCol.dispatchEvent({ type: 'click', target: pNavEls[0], isTrusted: true });

    // Open canvas page (replaces schema page & reuses pluginPaneHostElement)
    const inlineCanvasHandle = spc.openSettingsPage('orphan-plugin', 'extra-pg').handle;
    assert.ok(inlineCanvasHandle);
    assert.equal(canvasMountCount, 1);

    // Click native sidebar item -> closes inline pane & restores native content
    sidebarCol.dispatchEvent({ type: 'click', target: navGeneral, isTrusted: true });
    assert.equal(ui.getActivePluginPageKey(), null);
    assert.equal(inlineCanvasHandle.close(), false);

    // Trigger MutationObserver callback with various mutation records
    if (moInstances[0]) {
      moInstances[0].cb([]);
      moInstances[0].cb([{ target: body, addedNodes: [] }]);
    }
    t.mock.timers.tick(50);

    ui.dispose();
  } finally {
    ui.dispose();
    themeAndI18n.dispose();
    t.mock.timers.reset();
  }

  // Second lightweight instance: unavailable refresh, loading readyState + pending mountTimer cleared on dispose (lines 2299-2300, 2927-2940)
  const dom2 = createFullMockDom();
  dom2.doc.readyState = 'loading';
  let removedDomReady = false;
  const origRm = dom2.doc.removeEventListener.bind(dom2.doc);
  dom2.doc.removeEventListener = (type, fn) => {
    if (type === 'DOMContentLoaded') removedDomReady = true;
    origRm(type, fn);
  };
  const mo2 = [];
  dom2.win.MutationObserver = class FakeMO2 {
    constructor(cb) {
      this.cb = cb;
      mo2.push(this);
    }
    observe() {}
    disconnect() {}
  };
  const ui2 = createHostSettingsUi(dom2.doc, dom2.win, {
    hostBridge: {}, // no getHostAdminState -> ERR_HOST_ADMIN_UNAVAILABLE
    settingsUi: { anchorGroups: [['General'], ['Account']] },
  });
  try {
    assert.equal((await ui2.refresh()).reason, 'ERR_HOST_ADMIN_UNAVAILABLE');
    ui2.start();
    // Trigger MO with anchor candidate in addedNodes -> schedules mountTimer (30ms)
    const addedDiv = dom2.makeEl('div');
    const addedBtn = dom2.makeEl('button');
    addedBtn.textContent = 'General';
    addedDiv.appendChild(addedBtn);
    mo2[0].cb([{ target: dom2.body, addedNodes: [addedDiv] }]);
    // Dispose immediately BEFORE timer or DOMContentLoaded fires!
    ui2.dispose();
    assert.equal(removedDomReady, true);
  } finally {
    ui2.dispose();
  }
});

// ============================================================================
// 14. Additional branch & edge-case polish across renderer modules
// ============================================================================
test('TC-COV95-REN-05: extra branch polish for host-settings-ui, context-v3, section-action-registry, toast-manager, surface-geometry, and kernel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
  // A. host-settings-ui: without themeAndI18n (writeStoredLanguage catch, resolveLanguage 'en', no setProperty/removeProperty, SVG nav clone, not-built & extension-only bundle, extraPage click)
  const domH = createFullMockDom({ withShadow: true, withStyleMethods: false });
  domH.win.setTimeout = globalThis.setTimeout;
  domH.win.clearTimeout = globalThis.clearTimeout;
  domH.win.localStorage = {
    getItem() { return null; },
    setItem() { throw new Error('NO_QUOTA'); },
  };
  domH.win.navigator = {};
  const mWrap = domH.makeEl('div');
  const sbCol = domH.makeEl('div');
  sbCol.setMockRect({ left: 0, top: 0, width: 220, height: 600, right: 220, bottom: 600 });
  const navA = domH.makeEl('div');
  navA.appendChild(domH.makeEl('svg')); // SVG-only clone reference (lines 1081-1087)
  navA.appendChild(domH.makeTextNode('General'));
  const navB = domH.makeEl('div');
  navB.appendChild(domH.makeTextNode('Account'));
  sbCol.appendChild(navA);
  sbCol.appendChild(navB);
  const cp = domH.makeEl('div');
  cp.setMockRect({ left: 230, top: 0, width: 650, height: 600, right: 880, bottom: 600 });
  cp.appendChild(domH.makeEl('div'));
  mWrap.appendChild(sbCol);
  mWrap.appendChild(cp);
  domH.body.appendChild(mWrap);

  let stateVariant = 'not-built';
  let extraClicked = 0;
  const spcH = createSettingsPageCoordinator();
  spcH.registerSettingsPage(
    { pluginId: 'extra-only', displayName: 'ExtraOnly', trustLevel: 'trusted' },
    {
      id: 'pg-e',
      title: 'Extra E',
      render(bodyEl) {
        extraClicked += 1;
        bodyEl.appendChild(domH.makeEl('span'));
      },
      onClose() {
        // Leave a node in pluginShadowRoot during close to exercise pre-render cleanup (lines 2381-2383)
        const psr = uiH.getClosedShadowRoots()[1] || uiH.getClosedShadowRoots()[0];
        if (psr) psr.appendChild(domH.makeEl('div'));
      },
    }
  );
  const uiH = createHostSettingsUi(domH.doc, domH.win, {
    settingsPageCoordinator: spcH,
    settingsUi: { anchorGroups: [['General'], ['Account']] },
    hostBridge: {
      getHostAdminState: async () => {
        if (stateVariant === 'not-built') {
          return {
            ok: true,
            addons: [],
            remoteBundle: { built: false, needsRebuild: true },
          };
        }
        return {
          ok: true,
          addons: [],
          remoteBundle: {
            built: true,
            needsRebuild: false,
            hasUserscript: false,
            hasExtension: true,
            extensionDir: '/tmp/ext',
          },
        };
      },
    },
  });
  try {
    assert.equal(uiH.getLanguage(), 'en');
    assert.equal(uiH.setLanguage('ko'), 'ko'); // hits writeStoredLanguage catch (line 976)
    uiH.start();
    uiH.openPanel();
    await uiH.refresh();
    const srH = uiH.getClosedShadowRoots()[0];
    // Click extra orphan settings page button (line 2018)
    srH.querySelector('[data-ah-settings-page="extra-only:pg-e"]').dispatchEvent({ type: 'click', isTrusted: true });
    assert.equal(extraClicked, 1);
    // Re-open same page to trigger onClose leftover node cleanup (lines 2381-2383)
    spcH.openSettingsPage('extra-only', 'pg-e');
    assert.equal(extraClicked, 2);

    // Switch to up-to-date extension-only bundle state & click language + refresh + copy extension button
    stateVariant = 'ext-only';
    uiH.openPanel();
    await uiH.refresh();
    srH.querySelector('[data-ah-lang="en"]').dispatchEvent({ type: 'click', isTrusted: true });
    const extBtn = srH.querySelector('[data-ah-action="copy-extension-path"]');
    assert.ok(extBtn);
    assert.equal(srH.querySelector('[data-ah-action="copy-bookmarklet"]'), null);
    extBtn.dispatchEvent({ type: 'click', isTrusted: true });
    t.mock.timers.tick(1600);
  } finally {
    uiH.dispose();
  }

  // B. context-v3: mountCanvas with empty shadowRoot (lines 522-524) + Escape LIFO with 2 overlays + throwing onLocaleDidChange
  const domC = createFullMockDom({ withShadow: true });
  const emptyShadow = domC.makeEl('div');
  const peC = createPlacementEngine(domC.doc, domC.win);
  const tiC = createThemeAndI18n(domC.doc, domC.win);
  const cDisposers = [];
  const ctxC = createAddonContextV3({
    doc: domC.doc,
    win: domC.win,
    pluginMeta: { pluginId: 'p-c', trustLevel: 'trusted', uiSlots: [{ slotId: 'c1', slot: 'overlay' }] },
    styleManager: createStyleManager(domC.doc),
    slotManager: {
      mountSlot: () => ({ shadowRoot: emptyShadow }),
      unmountSlot: () => true,
    },
    surfaceGeometry: createSurfaceGeometry(domC.doc, domC.win),
    placementEngine: peC,
    regionObserver: createRegionObserver(domC.doc, domC.win),
    themeAndI18n: {
      ...tiC,
      onLocaleDidChange() {
        throw new Error('LOC_SUB_BOOM');
      },
    },
    toastManager: createToastAndDialogManager(domC.doc, domC.win),
    statusItemRegistry: createStatusItemRegistry(domC.doc, domC.win),
    settingsPageCoordinator: createSettingsPageCoordinator(),
    serviceBus: createServiceBus(),
    eventBus: createEventBus(),
    storageV3: createStorageV3(domC.win),
    registerCommand: () => ({ dispose() {} }),
    listCommands: () => [],
    invokeCommand: () => null,
    isElementInsideIgnored: () => false,
    assertActive: () => {},
    addDisposer: (fn) => cDisposers.push(fn),
    disposeSelf: () => { for (const d of cDisposers.slice()) d(); },
    runSafe: (fn) => fn(),
    addManagedListener: () => () => {},
  });
  ctxC.ui.mountCanvas('c1');
  assert.ok(emptyShadow.querySelector('[data-addon-host-tokens="1"]'));
  const closedOrder = [];
  const ov1 = ctxC.ui.openModal({
    getTitle: () => 'M1',
    closable: false,
    onClose: () => closedOrder.push('ov1'),
  });
  const ov2 = ctxC.ui.openPopup({
    title: 'P2',
    closeOnOutsideClick: false,
    onClose: () => closedOrder.push('ov2'),
  });
  assert.equal(ov1.element.parentNode === domC.body, true);
  assert.equal(ov2.element.parentNode === ov1.element, true);
  // First Escape closes topmost overlay (ov2) while underlying overlay (ov1) remains open (LIFO)
  let esc1Prevented = false;
  let esc1Stopped = false;
  domC.win.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() {
      esc1Prevented = true;
    },
    stopImmediatePropagation() {
      esc1Stopped = true;
    },
  });
  assert.equal(esc1Prevented, true);
  assert.equal(esc1Stopped, true);
  assert.deepEqual(closedOrder, ['ov2']);
  assert.equal(ov2.element.parentNode, null);
  assert.equal(ov1.element.parentNode === domC.body, true);

  // Second Escape closes the underlying overlay (ov1)
  let esc2Prevented = false;
  let esc2Stopped = false;
  domC.win.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() {
      esc2Prevented = true;
    },
    stopImmediatePropagation() {
      esc2Stopped = true;
    },
  });
  assert.equal(esc2Prevented, true);
  assert.equal(esc2Stopped, true);
  assert.deepEqual(closedOrder, ['ov2', 'ov1']);
  assert.equal(ov1.element.parentNode, null);
  assert.equal(ov1.close(), false);
  assert.equal(ov2.close(), false);
  ctxC.lifecycle.dispose();
  tiC.dispose();

  // C. section-action-registry: detached group replacement (lines 683-686), button click events, and doc without body/documentElement (line 480)
  const domS = createFullMockDom();
  const box1 = domS.makeEl('div');
  box1.setAttribute('data-sec-box', '1');
  domS.body.appendChild(box1);
  const regS = createSectionActionRegistry(domS.doc, domS.win, {
    uiSectionTargets: { sec1: { containerSelectors: ['[data-sec-box="1"]'] } },
  });
  let btnClicks = 0;
  regS.registerSectionAction('p1', { id: 'b1', target: 'sec1', label: 'Go', onClick: () => { btnClicks += 1; } });
  const mountedBtn = box1.querySelector('button');
  mountedBtn.dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(btnClicks, 0);
  mountedBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(btnClicks, 1);

  // Detach box1 (keep grp.parentNode === box1 with box1.isConnected = false) and mount a brand new box1 in body -> triggers lines 682-686!
  box1.isConnected = false;
  domS.body.removeChild(box1);
  const box2 = domS.makeEl('div');
  box2.setAttribute('data-sec-box', '1');
  domS.body.appendChild(box2);
  regS.syncDomNow();
  assert.ok(box2.querySelector('button'));

  // Cover line 480: doc.body & doc.documentElement null while group still has live parentNode
  const origBody = domS.doc.body;
  const origDocEl = domS.doc.documentElement;
  try {
    domS.doc.body = null;
    domS.doc.documentElement = null;
    regS.syncDomNow();
    assert.ok(box2.querySelector('button'));
  } finally {
    domS.doc.body = origBody;
    domS.doc.documentElement = origDocEl;
  }
  regS.dispose();
  assert.equal(box2.querySelector('button'), null);

  // D. toast-manager & surface-geometry remaining branches
  const domM = createFullMockDom({ withShadow: false });
  const tmNoShadow = createToastAndDialogManager(domM.doc, domM.win);
  domM.doc.body = null; // falls back to documentElement (lines 202, 452)
  const cfP = tmNoShadow.confirm({ pluginId: 'pm' }, { message: 'Hi' });
  const cfDlg = domM.html.querySelector('dialog');
  cfDlg.close = () => { throw new Error('CLOSE_BOOM'); };
  cfDlg.querySelector('[data-ag-dialog-confirm="1"]').dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(await cfP, true);

  // surface-geometry: doc with no querySelectorAll and no querySelector (line 220) + out-of-bounds rect (line 284)
  const sgNone = createSurfaceGeometry({}, { innerWidth: 800, innerHeight: 600 }, { uiSurfaces: { x: { selectors: ['.a'] } } });
  assert.equal(sgNone.getSurfaceBounds('x').matched, false);
  const domOob = createFullMockDom();
  const oobEl = domOob.makeEl('div');
  oobEl.setAttribute('data-oob', '1');
  oobEl.setMockRect({ left: 1500, top: 0, width: 100, height: 100, right: 1600, bottom: 100 });
  domOob.body.appendChild(oobEl);
  const sgOob = createSurfaceGeometry(domOob.doc, domOob.win, { uiSurfaces: { oob: { selectors: ['[data-oob="1"]'] } } });
  assert.equal(sgOob.getSurfaceBounds('oob').matched, false);

  // E. kernel: restricted vs trusted command isolation, runStagedPlugin sync/async/throw, managed listener after dispose
  const domK = createFullMockDom();
  const kernTok = 'ren05-kern-token-0123456789abcdef';
  const kern = createRendererKernel(domK.doc, domK.win);
  kern.boot({ docGenId: 1, hostToken: kernTok });
  const hTrust = kern.createPluginHandle({ pluginId: 'p-trust', apiVersion: 3, trustLevel: 'trusted' }, kernTok);
  const hRestr = kern.createPluginHandle({ pluginId: 'p-restr', apiVersion: 3, trustLevel: 'restricted' }, kernTok);
  hTrust.ui.registerCommand('secret-act', { run: () => 'secret' });
  assert.equal(hRestr.ui.listCommands().some((a) => a.pluginId === 'p-trust'), false);
  assert.throws(() => hRestr.ui.invokeCommand('p-trust', 'secret-act'), /ERR_ACTION_TRUST_FORBIDDEN/);
  assert.equal(kern.invokeHostAction('p-trust', 'secret-act', null, kernTok).result, 'secret');
  hTrust.ui.registerCommand('async-str-rej', { run: () => Promise.reject('str-err') });
  kern.invokeHostAction('p-trust', 'async-str-rej', null, kernTok);

  const st1 = kern.stagePluginHandle({ pluginId: 'p-st1', apiVersion: 3 }, kernTok);
  assert.equal(
    kern.runStagedModuleBundle(
      st1.runNonce,
      (defineJs) => defineJs('index.js', (m) => { m.exports = () => 'sync-ok'; }),
      'index.js'
    ).ok,
    true
  );
  const st2 = kern.stagePluginHandle({ pluginId: 'p-st2', apiVersion: 3 }, kernTok);
  assert.equal(
    (
      await kern.runStagedModuleBundle(
        st2.runNonce,
        (defineJs) => defineJs('index.js', (m) => { m.exports = async () => 'async-ok'; }),
        'index.js'
      )
    ).ok,
    true
  );
  const st3 = kern.stagePluginHandle({ pluginId: 'p-st3', apiVersion: 3 }, kernTok);
  assert.equal(
    kern.runStagedModuleBundle(
      st3.runNonce,
      (defineJs) => defineJs('index.js', (m) => { m.exports = () => { throw 'raw-sync-err'; }; }),
      'index.js'
    ).ok,
    false
  );
  const st4 = kern.stagePluginHandle({ pluginId: 'p-st4', apiVersion: 3 }, kernTok);
  assert.equal(
    (
      await kern.runStagedModuleBundle(
        st4.runNonce,
        (defineJs) => defineJs('index.js', (m) => { m.exports = () => Promise.reject('raw-async-err'); }),
        'index.js'
      )
    ).ok,
    false
  );

  const targetEl = domK.makeEl('button');
  targetEl.removeEventListener = () => { throw new Error('RM_L_ERR'); };
  let firedAfterDispose = 0;
  hTrust.lifecycle.addManagedListener(targetEl, 'click', () => { firedAfterDispose += 1; });
  kern.disposePlugin('p-trust', kernTok);
  targetEl.dispatchEvent({ type: 'click' }); // disposed -> ignored (line 754)
  assert.equal(firedAfterDispose, 0);
  kern.disposePlugin('p-restr', kernTok);
  kern.disposePlugin('p-st1', kernTok);
  kern.disposePlugin('p-st2', kernTok);
  } finally {
    t.mock.timers.reset();
  }
});
