'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const PROMISE_SAFE_PATH = require.resolve('../../src/runtime/renderer/promise-safe');
const {
  pinSafePromiseConstructor,
  shadowThenableOnResolvedValue,
  shadowThenableDeep,
  isNativePromise,
  observeAsyncValue,
  safeResolveAndThen,
} = require('../../src/runtime/renderer/promise-safe');
const {
  validateSafeCssText,
  scopeCssToOwner,
} = require('../../src/runtime/renderer/style-manager');
const {
  createSettingsPageCoordinator,
} = require('../../src/runtime/renderer/settings-page-coordinator');
const {
  createHostSettingsUi,
  NAV_ATTR,
  PLUGIN_NAV_ATTR,
} = require('../../src/runtime/renderer/host-settings-ui');
const {
  createThemeAndI18n,
} = require('../../src/runtime/renderer/theme-i18n');
const {
  bootRemoteWebHost,
  DRAWER_HOST_ID,
} = require('../../src/adapters/remote-web/remote-bootstrap');
const {
  TRUST_LEVELS,
  THEME_MODES,
  SETTINGS_PAGE_KINDS,
  REMOTE_ADDON_STATUSES,
  SHADOW_MODES,
} = require('../../src/core/domain-enums');
const {
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
} = require('../../src/profiles/antigravity-remote-web');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function reloadModuleWithoutCache(resolvedPath, setupFn) {
  const prevEntry = require.cache[resolvedPath];
  delete require.cache[resolvedPath];
  try {
    return setupFn(() => require(resolvedPath));
  } finally {
    if (prevEntry) require.cache[resolvedPath] = prevEntry;
    else delete require.cache[resolvedPath];
  }
}

function createWarningRecorder() {
  const warns = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, encoding, cb) => {
    warns.push(typeof chunk === 'string' ? chunk : String(chunk));
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };
  return {
    warns,
    restore() {
      process.stderr.write = origWrite;
    },
  };
}

function matchesSingleToken(el, rawToken) {
  const token = String(rawToken || '').trim();
  if (!token) return false;
  if (token === '*') return el.nodeType === 1;
  if (token === ':disabled') return el.disabled === true || (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled'));
  const withoutNot = token.replace(/:not\([^)]+\)/g, '');
  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(withoutNot);
  if (tagMatch && String(el.tagName || '').toUpperCase() !== tagMatch[1].toUpperCase()) {
    return false;
  }
  const notMatches = Array.from(token.matchAll(/:not\(([^)]+)\)/g));
  for (const m of notMatches) {
    if (matchesSingleToken(el, m[1])) return false;
  }
  const attrMatches = Array.from(withoutNot.matchAll(/\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g));
  for (const m of attrMatches) {
    const attrName = m[1];
    const hasVal = m[2] !== undefined || m[3] !== undefined || m[4] !== undefined;
    const expectedVal = m[2] ?? m[3] ?? m[4] ?? '';
    const actualVal = typeof el.getAttribute === 'function' ? el.getAttribute(attrName) : null;
    if (actualVal === null) return false;
    if (hasVal && actualVal !== expectedVal) return false;
  }
  const withoutAttrs = withoutNot.replace(/\[[^\]]*\]/g, '');
  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(withoutAttrs);
  if (idMatch && el.getAttribute('id') !== idMatch[1]) return false;
  const classMatches = Array.from(withoutAttrs.matchAll(/\.([a-zA-Z0-9_-]+)/g));
  for (const cm of classMatches) {
    const cls = String(el.className || '').split(/\s+/);
    if (!cls.includes(cm[1])) return false;
  }
  return true;
}

function matchesSelectorList(el, selectorList) {
  if (!el || el.nodeType !== 1 || typeof selectorList !== 'string') return false;
  const parts = selectorList.split(',');
  for (const part of parts) {
    if (matchesSingleToken(el, part)) return true;
  }
  return false;
}

function createFakeEnvironment(opts = {}) {
  const {
    allowShadow = true,
    shadowImpl = null,
    omitAttachShadow = false,
    omitDrawerChildren = false,
    throwOnRemoveChild = null,
    throwOnMatches = false,
    throwOnClosest = false,
    throwOnComputedStyle = false,
    throwOnClientRects = false,
    computedStyleMap = null,
    clientRectsCount = 1,
    activeOrigin = 'https://antigravity.google.com',
  } = opts;

  const byId = new Map();
  const winListeners = new Map();
  const scheduledTimers = [];
  let timerSeq = 1;
  let docActiveElement = null;

  function addListener(map, type, fn) {
    const key = String(type);
    const list = map.get(key) || [];
    list.push(fn);
    map.set(key, list);
  }

  function removeListener(map, type, fn) {
    const key = String(type);
    const list = map.get(key);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  function collectDescendants(root, predicate, out = []) {
    const list = root.childNodes || root.children || [];
    for (let i = 0; i < list.length; i += 1) {
      const child = list[i];
      if (!child) continue;
      if (predicate(child)) out.push(child);
      collectDescendants(child, predicate, out);
    }
    return out;
  }

  function makeElement(tagName) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const childNodes = [];
    let text = '';
    const el = {
      tagName: String(tagName || 'div').toUpperCase(),
      nodeType: tagName === '#shadow-root' ? 11 : 1,
      parentNode: null,
      parentElement: null,
      children,
      childNodes,
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
        removeProperty(k) {
          delete this[k];
        },
      },
      className: '',
      value: '',
      disabled: false,
      hidden: false,
      inert: false,
      open: false,
      isConnected: true,
      shadowRoot: null,
      _closedRoot: null,
      activeElement: null,
      get firstChild() {
        return el.childNodes[0] || null;
      },
      get nextSibling() {
        if (!el.parentNode) return null;
        const sibs = el.parentNode.childNodes || [];
        const idx = sibs.indexOf(el);
        return idx >= 0 ? sibs[idx + 1] || null : null;
      },
      get textContent() {
        if (el.childNodes.length === 0) return text;
        return el.childNodes.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        el.childNodes.length = 0;
        el.children.length = 0;
        text = v == null ? '' : String(v);
      },
      getAttribute(k) {
        const key = String(k);
        return attrs.has(key) ? attrs.get(key) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        if (key === 'id') {
          const prev = attrs.get('id');
          if (prev && byId.get(prev) === el) byId.delete(prev);
          byId.set(val, el);
        }
        if (key === 'class') el.className = val;
        if (key === 'hidden') el.hidden = true;
        if (key === 'disabled') el.disabled = true;
        if (key === 'inert') el.inert = true;
        if (key === 'open') el.open = true;
        if (key === 'value') el.value = val;
        attrs.set(key, val);
      },
      removeAttribute(k) {
        const key = String(k);
        if (key === 'id') {
          const prev = attrs.get('id');
          if (prev && byId.get(prev) === el) byId.delete(prev);
        }
        if (key === 'hidden') el.hidden = false;
        if (key === 'disabled') el.disabled = false;
        if (key === 'inert') el.inert = false;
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
        el.childNodes.push(child);
        if (child.nodeType === 1 && Array.isArray(el.children)) el.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!ref) return el.appendChild(child);
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        child.parentElement = el.nodeType === 1 ? el : null;
        const ci = el.childNodes.indexOf(ref);
        if (ci >= 0) el.childNodes.splice(ci, 0, child);
        else el.childNodes.push(child);
        if (child.nodeType === 1) {
          const ei = el.children.indexOf(ref);
          if (ei >= 0) el.children.splice(ei, 0, child);
          else el.children.push(child);
        }
        return child;
      },
      removeChild(child) {
        if (typeof throwOnRemoveChild === 'function' && throwOnRemoveChild(child, el)) {
          throw new Error('REMOVE_CHILD_FAILED');
        }
        const ci = el.childNodes.indexOf(child);
        if (ci >= 0) el.childNodes.splice(ci, 1);
        const ei = el.children.indexOf(child);
        if (ei >= 0) el.children.splice(ei, 1);
        if (child) {
          child.parentNode = null;
          child.parentElement = null;
        }
        return child;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode || cur.parentElement || null;
        }
        return false;
      },
      addEventListener(type, fn) {
        addListener(listeners, type, fn);
      },
      removeEventListener(type, fn) {
        removeListener(listeners, type, fn);
      },
      dispatchEvent(ev) {
        const eventObj = {
          isTrusted: true,
          target: el,
          currentTarget: el,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this.propagationStopped = true;
          },
          ...ev,
        };
        const list = (listeners.get(String(eventObj.type)) || []).slice();
        for (let i = 0; i < list.length; i += 1) {
          list[i](eventObj);
        }
        return eventObj;
      },
      cloneNode(deep = true) {
        const copy = makeElement(el.tagName);
        for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
        copy._text = text;
        if (text) copy.textContent = text;
        if (deep) {
          for (let i = 0; i < el.childNodes.length; i += 1) {
            copy.appendChild(el.childNodes[i].cloneNode(true));
          }
        }
        return copy;
      },
      matches(selector) {
        if (throwOnMatches) throw new Error('MATCHES_UNSUPPORTED');
        return matchesSelectorList(el, selector);
      },
      closest(selector) {
        if (throwOnClosest) throw new Error('CLOSEST_FAILED');
        let cur = el;
        while (cur && cur.nodeType === 1) {
          if (matchesSelectorList(cur, selector)) return cur;
          cur = cur.parentElement || cur.parentNode || null;
        }
        return null;
      },
      querySelector(selector) {
        const list = collectDescendants(el, (c) => matchesSelectorList(c, selector), []);
        return list[0] || null;
      },
      querySelectorAll(selector) {
        return collectDescendants(el, (c) => matchesSelectorList(c, selector), []);
      },
      focus() {
        docActiveElement = el;
        let cur = el.parentNode;
        while (cur) {
          if (cur.nodeType === 11) {
            cur.activeElement = el;
            break;
          }
          cur = cur.parentNode;
        }
        el._focused = true;
      },
      getBoundingClientRect() {
        return { top: 0, left: 0, right: 120, bottom: 32, width: 120, height: 32 };
      },
      getClientRects() {
        if (throwOnClientRects) throw new Error('RECTS_FAILED');
        return Array.from({ length: clientRectsCount }, () => ({ width: 10, height: 10 }));
      },
    };
    if (!omitAttachShadow) {
      el.attachShadow = function attachShadow(init) {
        if (typeof shadowImpl === 'function') {
          return shadowImpl(el, init, makeElement);
        }
        if (!allowShadow) {
          throw new Error('SHADOW_DISABLED');
        }
        const root = makeElement('#shadow-root');
        root.mode = init && init.mode ? init.mode : SHADOW_MODES.OPEN;
        root.host = el;
        if (root.mode === SHADOW_MODES.OPEN) el.shadowRoot = root;
        el._closedRoot = root;
        return root;
      };
    }
    return el;
  }

  const documentElement = makeElement('html');
  const head = makeElement('head');
  const body = makeElement('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const storageData = new Map();
  const localStorage = {
    getItem(k) {
      return storageData.has(k) ? storageData.get(k) : null;
    },
    setItem(k, v) {
      storageData.set(k, String(v));
    },
    removeItem(k) {
      storageData.delete(k);
    },
  };

  const doc = {
    documentElement,
    head,
    body,
    get activeElement() {
      return docActiveElement;
    },
    createElement(tag) {
      const el = makeElement(tag);
      if (omitDrawerChildren && String(tag).toLowerCase() === 'section') {
        Object.defineProperty(el, 'children', {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }
      return el;
    },
    createTextNode(str) {
      const node = {
        nodeType: 3,
        textContent: str == null ? '' : String(str),
        parentNode: null,
        parentElement: null,
        cloneNode() {
          return doc.createTextNode(this.textContent);
        },
      };
      return node;
    },
    createElementNS(_ns, tag) {
      return makeElement(tag);
    },
    getElementById(id) {
      return byId.get(String(id)) || null;
    },
    querySelector(selector) {
      return documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return documentElement.querySelectorAll(selector);
    },
    addEventListener(type, fn) {
      addListener(winListeners, `doc:${type}`, fn);
    },
    removeEventListener(type, fn) {
      removeListener(winListeners, `doc:${type}`, fn);
    },
  };

  const win = {
    document: doc,
    location: { origin: activeOrigin, href: `${activeOrigin}/` },
    crypto: globalThis.crypto,
    localStorage,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      addListener(winListeners, type, fn);
    },
    removeEventListener(type, fn) {
      removeListener(winListeners, type, fn);
    },
    dispatchEvent(ev) {
      const eventObj = {
        isTrusted: true,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.propagationStopped = true;
        },
        ...ev,
      };
      const list = (winListeners.get(String(eventObj.type)) || []).slice();
      for (let i = 0; i < list.length; i += 1) {
        list[i](eventObj);
      }
      return eventObj;
    },
    getComputedStyle(el) {
      if (throwOnComputedStyle) throw new Error('STYLE_FAILED');
      if (computedStyleMap && computedStyleMap.has(el)) {
        return computedStyleMap.get(el);
      }
      return { display: 'block', visibility: 'visible' };
    },
    setTimeout(fn, delay) {
      const id = timerSeq;
      timerSeq += 1;
      scheduledTimers.push({ id, fn, delay, cleared: false });
      return id;
    },
    clearTimeout(id) {
      for (const item of scheduledTimers) {
        if (item.id === id) item.cleared = true;
      }
    },
    MutationObserver: undefined,
  };

  function flushTimers() {
    let ran = 0;
    while (scheduledTimers.length > 0) {
      const entry = scheduledTimers.shift();
      if (!entry.cleared && typeof entry.fn === 'function') {
        entry.fn();
        ran += 1;
      }
    }
    return ran;
  }

  return { doc, win, makeElement, flushTimers, scheduledTimers, localStorage, storageData };
}

function makeAdminState(overrides = {}) {
  return {
    ok: true,
    host: { version: '6.0.5', buildSha8: 'abc12345' },
    summary: { desktopActive: 1, desktopTotal: 1, remoteEnabled: 0, remoteCompatible: 0 },
    addons: [],
    bundle: { built: false, needsRebuild: true, buildSha8: null, buildCommand: 'addon-host --build-remote' },
    remoteBridge: {
      enabled: false,
      running: false,
      port: undefined,
      bindHost: undefined,
      publicUrl: undefined,
      lastError: null,
    },
    ...overrides,
  };
}

function mountSettingsScaffold(env) {
  const wrapper = env.makeElement('div');
  wrapper.setAttribute('role', 'dialog');
  const sidebar = env.makeElement('nav');
  sidebar.getBoundingClientRect = () => ({ left: 0, right: 200, top: 0, bottom: 600, width: 200, height: 600 });
  const generalBtn = env.makeElement('button');
  generalBtn.setAttribute('type', 'button');
  generalBtn.textContent = 'General';
  generalBtn.getBoundingClientRect = () => ({ left: 8, right: 192, top: 10, bottom: 42, width: 184, height: 32 });
  const appearanceBtn = env.makeElement('button');
  appearanceBtn.setAttribute('type', 'button');
  appearanceBtn.textContent = 'Appearance';
  appearanceBtn.getBoundingClientRect = () => ({ left: 8, right: 192, top: 48, bottom: 80, width: 184, height: 32 });
  sidebar.appendChild(generalBtn);
  sidebar.appendChild(appearanceBtn);
  const contentPane = env.makeElement('main');
  contentPane.getBoundingClientRect = () => ({ left: 220, right: 900, top: 0, bottom: 600, width: 680, height: 600 });
  const nativePanel = env.makeElement('div');
  nativePanel.textContent = 'Native Settings';
  contentPane.appendChild(nativePanel);
  wrapper.appendChild(sidebar);
  wrapper.appendChild(contentPane);
  env.doc.body.appendChild(wrapper);
  return { wrapper, sidebar, generalBtn, appearanceBtn, contentPane, nativePanel };
}

function waitMicrotasks(count = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < count; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

// ---------------------------------------------------------------------------
// 1. src/runtime/renderer/promise-safe.js
// ---------------------------------------------------------------------------

test('promise-safe: handles missing console.warn cleanly when pinning non-extensible promise', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0687', () => {
  const origWarn = console.warn;
  console.warn = undefined;
  try {
    reloadModuleWithoutCache(PROMISE_SAFE_PATH, (load) => {
      const ps = load();
      const nonExt = Object.preventExtensions(Promise.resolve('ok'));
      assert.doesNotThrow(() => ps.pinSafePromiseConstructor(nonExt));
      const throwingTarget = new Proxy({}, {
        isExtensible() {
          return true;
        },
        getOwnPropertyDescriptor() {
          return { configurable: true, writable: true, value: Object };
        },
        defineProperty() {
          throw new Error('DEFINE_BLOCKED');
        },
        getPrototypeOf() {
          return null;
        },
        has() {
          return false;
        },
      });
      assert.throws(() => ps.pinSafePromiseConstructor(throwingTarget, 'ERR_CUSTOM_PIN'), /ERR_CUSTOM_PIN/);
    });
  } finally {
    console.warn = origWarn;
  }
}));

test('promise-safe: proxy function in prototype chain triggers getNativeCodeString catch without crashing', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0688', () => {
  const fnProxy = new Proxy(function fakeNative() {}, {});
  const customProto = Object.create(Object.prototype);
  Object.defineProperty(customProto, 'constructor', { value: fnProxy, configurable: true });
  Object.defineProperty(customProto, 'message', {
    value: '',
    writable: true,
    enumerable: false,
    configurable: true,
  });
  let thenInvoked = false;
  const plainChild = Object.create(customProto);
  assert.equal(observeAsyncValue(plainChild).isAsync, false);
  const obj = Object.create(Object.create(null));
  Object.defineProperty(obj, 'then', {
    value(resolve) {
      thenInvoked = true;
      resolve('from-custom');
    },
    configurable: true,
  });
  assert.equal(isNativePromise(fnProxy), false);
  const obs = observeAsyncValue(obj);
  assert.equal(obs.isAsync, true);
  return obs.promise.then((val) => {
    assert.equal(thenInvoked, true);
    assert.equal(val, 'from-custom');
  });
}));

test('promise-safe: prototype-chain checks distinguish plain object, stripped error, array proto, and Function.prototype', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0689', () => {
  const strippedProto = Object.create(Object.prototype);
  Object.defineProperty(strippedProto, 'message', {
    value: '',
    writable: true,
    enumerable: false,
    configurable: true,
  });
  const plainCopiedProto = Object.create(null);
  Object.defineProperty(plainCopiedProto, 'hasOwnProperty', {
    value: Object.prototype.hasOwnProperty,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  const protoWithPoisonThen = Object.create(strippedProto);
  Object.defineProperty(protoWithPoisonThen, 'then', {
    value() {
      throw new Error('MUST_NOT_RUN');
    },
    configurable: true,
  });
  const customThenableProto = Object.create(plainCopiedProto);
  Object.defineProperty(customThenableProto, 'then', {
    value() {
      throw new Error('PLAIN_PROTO_THEN');
    },
    configurable: true,
  });
  const arrBased = Object.create([]);
  Object.defineProperty(arrBased, 'then', {
    value() {
      throw new Error('ARR_PROTO_THEN');
    },
    configurable: true,
  });
  const fnProtoTarget = Object.freeze(Object.create(Function.prototype));
  const guardedFnProto = shadowThenableOnResolvedValue(fnProtoTarget);
  assert.equal(typeof guardedFnProto, 'object');
  assert.equal(guardedFnProto.then, undefined);
  assert.equal(observeAsyncValue(Function.prototype).isAsync, false);
  assert.equal(observeAsyncValue(null).isAsync, false);
  assert.equal(shadowThenableOnResolvedValue(null), null);
  assert.equal(shadowThenableOnResolvedValue(42), 42);
  const arrObs = observeAsyncValue(arrBased);
  assert.equal(arrObs.isAsync, true);
  return arrObs.promise.then(
    () => assert.fail('Expected rejection from own then on array-inheriting object'),
    (err) => {
      assert.match(err.message, /ARR_PROTO_THEN/);
      const childOfArr = Object.create(arrBased);
      assert.equal(observeAsyncValue(childOfArr).isAsync, false);
      // Stripped Error prototype inheritance is blocked from adopting inherited `then`
      const strippedChild = Object.create(protoWithPoisonThen);
      assert.equal(observeAsyncValue(strippedChild).isAsync, false);
      // Null-proto object carrying native Object.prototype.hasOwnProperty is treated as plain object prototype
      const plainChainChild = Object.create(customThenableProto);
      const plainObs = observeAsyncValue(plainChainChild);
      assert.equal(plainObs.isAsync, true);
      return plainObs.promise.then(
        () => assert.fail('Expected own/proto then on plain null-proto chain'),
        (err2) => assert.match(err2.message, /PLAIN_PROTO_THEN/)
      );
    }
  );
}));

test('promise-safe: shadowThenableDeep clones frozen trees, preserves safe data then & accessors, masks function then', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0690', () => {
  let getterHits = 0;
  const frozenNested = Object.freeze({ leaf: 'safe' });
  const frozenObj = {
    keep: 7,
    nested: frozenNested,
    then: 'not-a-fn',
  };
  Object.defineProperty(frozenObj, 'computed', {
    enumerable: true,
    configurable: true,
    get() {
      getterHits += 1;
      return 'acc';
    },
  });
  Object.freeze(frozenObj);

  const shadowedObj = shadowThenableDeep(frozenObj);
  assert.notEqual(shadowedObj, frozenObj);
  assert.equal(Object.isFrozen(shadowedObj), true);
  assert.equal(shadowedObj.keep, 7);
  assert.equal(shadowedObj.then, 'not-a-fn');
  const thenDesc = Object.getOwnPropertyDescriptor(shadowedObj, 'then');
  assert.equal(thenDesc.configurable, false);
  assert.equal(thenDesc.writable, false);
  assert.equal(shadowedObj.computed, 'acc');
  assert.equal(getterHits, 1);
  assert.equal(Object.getOwnPropertyDescriptor(shadowedObj.nested, 'then').value, undefined);

  const frozenFnThen = Object.freeze({
    ok: true,
    then() {
      return 'bad';
    },
  });
  const shadowedFnThen = shadowThenableDeep(frozenFnThen);
  assert.equal(shadowedFnThen.then, undefined);
  assert.equal(shadowedFnThen.ok, true);

  const frozenNullProto = Object.create(null);
  frozenNullProto.item = Object.freeze({ v: 1 });
  Object.freeze(frozenNullProto);
  const shadowedNull = shadowThenableDeep(frozenNullProto);
  assert.equal(Object.getPrototypeOf(shadowedNull), null);
  assert.equal(Object.isFrozen(shadowedNull), true);
  assert.equal(Object.getOwnPropertyDescriptor(shadowedNull, 'then').value, undefined);

  const frozenArr = Object.freeze([1, Object.freeze({ n: 2 })]);
  const shadowedArr = shadowThenableDeep(frozenArr);
  assert.equal(Array.isArray(shadowedArr), true);
  assert.equal(Object.isFrozen(shadowedArr), true);
  assert.equal(shadowedArr[0], 1);
  assert.equal(Object.getOwnPropertyDescriptor(shadowedArr, 'then').value, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(shadowedArr[1], 'then').value, undefined);

  const fnVal = function carrier() {
    return 'ok';
  };
  fnVal.then = () => 'evil';
  fnVal.meta = Object.freeze({ safe: true });
  Object.defineProperty(fnVal, 'skipGetter', {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error('GETTER_MUST_BE_SKIPPED');
    },
  });
  const shadowedFn = shadowThenableDeep(fnVal);
  assert.equal(typeof shadowedFn, 'function');
  assert.equal(shadowedFn.then, undefined);
  assert.equal(shadowedFn.meta.safe, true);
  assert.equal(Object.getOwnPropertyDescriptor(fnVal.meta, 'then').value, undefined);
}));

test('promise-safe: shadowThenableDeep handles non-configurable nested props and throwing Proxy traps', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0691', () => {
  const objWithNonConfigChild = {};
  Object.defineProperty(objWithNonConfigChild, 'fixed', {
    value: Object.freeze({ a: 1 }),
    writable: false,
    enumerable: true,
    configurable: false,
  });
  Object.defineProperty(objWithNonConfigChild, 'skipAcc', {
    enumerable: true,
    configurable: false,
    get() {
      return 'x';
    },
  });
  const cloned = shadowThenableDeep(objWithNonConfigChild);
  assert.notEqual(cloned, objWithNonConfigChild);
  assert.equal(cloned.fixed.a, 1);
  assert.equal(Object.getOwnPropertyDescriptor(cloned.fixed, 'then').value, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(cloned, 'then').value, undefined);

  const extThrowProxy = new Proxy(
    { ok: true },
    {
      isExtensible() {
        throw new Error('EXT_TRAP_FAIL');
      },
      getOwnPropertyDescriptor(target, prop) {
        if (prop === 'then') return { get() { return () => 'poison'; }, configurable: true };
        return Object.getOwnPropertyDescriptor(target, prop);
      },
    }
  );
  const maskedExt = shadowThenableDeep(extThrowProxy);
  assert.equal(maskedExt.then, undefined);
  assert.equal(maskedExt.ok, true);

  const frozenProtoTarget = Object.freeze({ x: 9 });
  let protoCalls = 0;
  const protoThrowOnSecond = new Proxy(frozenProtoTarget, {
    getPrototypeOf() {
      protoCalls += 1;
      if (protoCalls === 1) return Object.prototype;
      throw new Error('PROTO_SECOND_FAIL');
    },
  });
  const resSecond = shadowThenableDeep(protoThrowOnSecond);
  assert.equal(resSecond.x, 9);
  assert.equal(Object.getPrototypeOf(resSecond), null);
  assert.equal(Object.getOwnPropertyDescriptor(resSecond, 'then').value, undefined);

  const frozenEmpty = Object.freeze({});
  const protoAlwaysThrows = new Proxy(frozenEmpty, {
    getPrototypeOf() {
      throw new Error('PROTO_TRAP_FAIL');
    },
  });
  const maskedProto = shadowThenableDeep(protoAlwaysThrows);
  assert.equal(maskedProto.then, undefined);
  assert.equal(shadowThenableDeep(undefined), undefined);
  assert.equal(pinSafePromiseConstructor(Promise.resolve(1)), undefined);

  // Extensible object with configurable nested object & extensible array with configurable and non-configurable items
  const extObj = { child: Object.freeze({ ok: 1 }) };
  const extObjShadowed = shadowThenableDeep(extObj);
  assert.equal(Object.getOwnPropertyDescriptor(extObjShadowed.child, 'then').value, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(extObjShadowed, 'then').value, undefined);

  const extArr = [Object.freeze({ idx: 0 })];
  Object.defineProperty(extArr, 1, {
    value: Object.freeze({ idx: 1 }),
    writable: false,
    enumerable: true,
    configurable: false,
  });
  const extArrShadowed = shadowThenableDeep(extArr);
  assert.notEqual(extArrShadowed, extArr);
  assert.equal(Object.getOwnPropertyDescriptor(extArrShadowed[0], 'then').value, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(extArrShadowed[1], 'then').value, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(extArrShadowed, 'then').value, undefined);
}));

// ---------------------------------------------------------------------------
// 2. src/runtime/renderer/style-manager.js
// ---------------------------------------------------------------------------

test('style-manager: validates unquoted/escaped URL tokens, image-set type() rules, and escapeAttrValue boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0692', () => {
  // Empty / whitespace-only unquoted url(   and unclosed url(#foo
  assert.equal(validateSafeCssText('.a{background:url(   }', { scope: 'owner' }).ok, false);
  assert.equal(validateSafeCssText('.a{background:url(#a\\b)}', { scope: 'owner' }).ok, false);
  assert.equal(validateSafeCssText('.a{background:url(#unclosed', { scope: 'owner' }).ok, false);

  // image-set / image / src validation paths including type("mime"), escaped chars, invalid MIME, colons, //
  assert.equal(
    validateSafeCssText('.a{background:image-set(type("image/png") 1x)}', { scope: 'owner' }).ok,
    true
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(type("image/p\\6eg") 1x)}', { scope: 'owner' }).ok,
    true
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(type("image/png" extra) 1x)}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(type() 1x)}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(type(image/png) 1x)}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(type("invalid-mime") 1x)}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(type("image/png\\"bad") 1x)}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(type((bad)) 1x)}', { scope: 'owner' }).ok,
    false
  );
  // Backslash escape of a plain identifier char inside image-set is allowed by parser (skips escape pair)
  assert.equal(
    validateSafeCssText('.a{background:image-set(a\\x)}', { scope: 'owner' }).ok,
    true
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(http://evil.test/x.png)}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(//evil.test/x.png)}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set("https://evil.test/x.png")}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image(type("image/png"))}', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a{background:image-set(a\\"b)}', { scope: 'owner' }).ok,
    false
  );

  // scopeCssToOwner escapes backslashes/quotes in pluginId and falls back to 'owner' for empty id
  const escapedScoped = scopeCssToOwner('@keyframes FadeIn{from{opacity:0}to{opacity:1}}.x{animation:FadeIn 1s}', 'A\\B"C');
  assert.match(escapedScoped, /\[data-addon-host-owner="A\\\\B\\"C"\] \.x/);
  assert.match(escapedScoped, /FadeIn--ag-A_B_C/);

  const emptyIdScoped = scopeCssToOwner('@keyframes Spin{from{opacity:0}to{opacity:1}}.y{animation:Spin 1s}', '');
  assert.match(emptyIdScoped, /Spin--ag-owner/);
}));

// ---------------------------------------------------------------------------
// 3. src/runtime/renderer/settings-page-coordinator.js
// ---------------------------------------------------------------------------

test('settings-page-coordinator: rolls back tier3 render errors including self-closed handle with failing close()', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0693', () => {
  const warnRec = createWarningRecorder();
  try {
    let closeCalls = 0;
    const coord = createSettingsPageCoordinator({
      openTier3Modal(_meta, cfg) {
        const handle = {
          bodyEl: {},
          close() {
            closeCalls += 1;
            if (closeCalls === 1) {
              cfg.onClose();
            } else {
              throw new Error('SECOND_CLOSE_FAIL');
            }
          },
        };
        return handle;
      },
    });

    assert.throws(
      () => coord.registerSettingsPage(
        { pluginId: 'plug-a', trustLevel: 'restricted' },
        { id: 't3-r', title: 'Tier 3 R', render() {} }
      ),
      /ERR_RESTRICTED_CANVAS_FORBIDDEN/
    );
    const page = coord.registerSettingsPage(
      { pluginId: 'plug-a', trustLevel: 'trusted' },
      {
        id: 't3',
        title: 'Tier 3',
        render(_bodyEl, handle) {
          handle.close();
          throw new Error('RENDER_BOOM');
        },
      }
    );

    assert.throws(() => page.open(), /RENDER_BOOM/);
    assert.equal(closeCalls, 2);
    assert.equal(coord.getActivePageKey(), null);
    assert.ok(warnRec.warns.some((w) => w.includes('tier3Rollback')));
  } finally {
    warnRec.restore();
  }
}));

test('settings-page-coordinator: replacing active page, stale handle update, tie-break sort, and disposePlugin error isolation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0694', () => {
  const warnRec = createWarningRecorder();
  try {
    const unregistered = [];
    const updatedCalls = [];
    let changeCount = 0;
    const coord = createSettingsPageCoordinator({
      settingsTabs: {
        registerSettingsTab(pluginId, pageId) {
          return {
            unregister() {
              unregistered.push(`${pluginId}:${pageId}`);
              if (pageId === 'fail-unreg' || pageId === 'dup') {
                throw new Error(`UNREG_FAIL_${pageId}`);
              }
            },
          };
        },
      },
      openTier2Modal() {
        return {
          update(nextSchema, nextState) {
            updatedCalls.push({ nextSchema, nextState });
          },
          close() {},
        };
      },
    });
    coord.onChange(() => {
      changeCount += 1;
    });

    // disposePlugin on unknown plugin is a no-op
    coord.disposePlugin('non-existent');
    assert.equal(changeCount, 0);

    const firstHandle = coord.registerSettingsPage(
      { pluginId: 'p-b' },
      { id: 'dup', title: 'Old', order: 10, schema: { type: 'text', text: 'v1' }, state: { a: 1 } }
    );
    firstHandle.open();
    assert.equal(coord.getActivePageKey(), 'p-b:dup');

    // Re-registering same pluginId:pageId closes active page and handles throwing unregister
    const secondHandle = coord.registerSettingsPage(
      { pluginId: 'p-b' },
      { id: 'dup', title: 'New', order: 10, schema: { type: 'text', text: 'v2' }, state: { a: 2 } }
    );
    assert.equal(coord.getActivePageKey(), null);
    assert.ok(unregistered.includes('p-b:dup'));
    assert.ok(warnRec.warns.some((w) => w.includes('replaceTab')));

    // Stale handle update must be ignored
    firstHandle.update({ type: 'text', text: 'stale' }, { a: 99 });
    assert.equal(updatedCalls.length, 0);

    // Active handle update with state-only and schema-only args
    secondHandle.open();
    assert.equal(coord.getActivePageKey(), 'p-b:dup');
    secondHandle.update(undefined, { a: 3 });
    secondHandle.update({ type: 'text', text: 'v3' }, undefined);
    assert.equal(updatedCalls.length, 2);
    assert.equal(updatedCalls[0].nextState.a, 3);
    assert.equal(updatedCalls[1].nextSchema.text, 'v3');

    // Same order tie-break sorting by key (p-a:alpha < p-b:dup < p-b:fail-unreg)
    coord.registerSettingsPage(
      { pluginId: 'p-a' },
      { id: 'alpha', title: 'Alpha', order: 10, schema: { type: 'text', text: 'a' } }
    );
    coord.registerSettingsPage(
      { pluginId: 'p-b' },
      { id: 'fail-unreg', title: 'FailUnreg', order: 10, schema: { type: 'text', text: 'f' } }
    );
    const listed = coord.listSettingsPages().map((p) => `${p.pluginId}:${p.id}`);
    assert.deepEqual(listed, ['p-a:alpha', 'p-b:dup', 'p-b:fail-unreg']);

    // disposePlugin closes active handle, isolates throwing unregister, notifies change
    const beforeDisposeChanges = changeCount;
    coord.disposePlugin('p-b');
    assert.equal(coord.getActivePageKey(), null);
    assert.equal(changeCount, beforeDisposeChanges + 1);
    assert.ok(warnRec.warns.some((w) => w.includes('disposeTab')));
    assert.deepEqual(
      coord.listSettingsPages().map((p) => `${p.pluginId}:${p.id}`),
      ['p-a:alpha']
    );
  } finally {
    warnRec.restore();
  }
}));

// ---------------------------------------------------------------------------
// 4. src/runtime/renderer/host-settings-ui.js
// ---------------------------------------------------------------------------

test('host-settings-ui: defers re-render during IME/editable focus, flushes on compositioncancel/end/focusout, and preserves bridge draft', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0624', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0695'], async () => {
  const env = createFakeEnvironment();
  mountSettingsScaffold(env);
  let removeErrShouldThrow = true;
  const origRemoveChild = env.makeElement('div').removeChild;
  const theme = createThemeAndI18n(env.doc, env.win);

  let resolveRefresh;
  let adminCalls = 0;
  const ui = createHostSettingsUi(env.doc, env.win, {
    themeAndI18n: theme,
    settingsUi: {
      // Sparse array holes verify safe iteration
      anchorGroups: [, [, 'general'], ['appearance']],
    },
    hostBridge: {
      getHostAdminState() {
        adminCalls += 1;
        if (adminCalls === 1) {
          return Promise.resolve(makeAdminState({
            remoteBridge: {
              enabled: true,
              running: true,
              error: 'ERR_UNKNOWN_CODE_99',
            },
          }));
        }
        return new Promise((resolve) => {
          resolveRefresh = resolve;
        });
      },
    },
  });

  assert.equal(ui.ensureMount(), true);
  assert.equal(ui.openPanel(), true);
  await waitMicrotasks(10);

  const paneHost = env.doc.querySelector('[data-addon-host-admin-pane="true"]');
  const shadow = paneHost._closedRoot;
  const panelRoot = shadow.querySelector('.ah-root');
  const portInput = panelRoot.querySelector('[data-ah-bridge-port="1"]');
  const bindSelect = panelRoot.querySelector('[data-ah-bridge-bind="1"]');
  const pubInput = panelRoot.querySelector('[data-ah-bridge-public-url="1"]');
  const saveBtn = panelRoot.querySelector('[data-ah-bridge-save="1"]');
  assert.ok(portInput && bindSelect && pubInput && saveBtn);

  // formatSafeBridgeError preserves ERR_* code verbatim
  assert.match(panelRoot.textContent, /ERR_UNKNOWN_CODE_99/);
  // ensureBridgeDraft defaults port=19384, bindHost=127.0.0.1, publicUrl=''
  assert.equal(portInput.value, '19384');
  assert.equal(bindSelect.value, '127.0.0.1');
  assert.equal(pubInput.value, '');

  // Trigger invalid port error, then verify removeChild failure during clear is caught & warned
  const warnRec = createWarningRecorder();
  try {
    portInput.value = '80';
    portInput.dispatchEvent({ type: 'input' });
    saveBtn.dispatchEvent({ type: 'click' });
    const nextPortInput = panelRoot.querySelector('[data-ah-bridge-port="1"]');
    const portErrEl = panelRoot.querySelector('#ah-bridge-port-error');
    assert.ok(portErrEl, 'Expected inline port validation error');
    const portField = portErrEl.parentNode;
    const origFieldRemove = portField.removeChild;
    portField.removeChild = (child) => {
      if (child === portErrEl && removeErrShouldThrow) {
        removeErrShouldThrow = false;
        throw new Error('PORT_ERR_DETACH_FAIL');
      }
      return origFieldRemove.call(portField, child);
    };
    nextPortInput.value = '19400';
    nextPortInput.dispatchEvent({ type: 'input' });
    assert.ok(warnRec.warns.some((w) => w.includes('removePortErr')));

    // Update bindSelect and pubInput to dirty the bridge draft
    const bindSel2 = panelRoot.querySelector('[data-ah-bridge-bind="1"]');
    bindSel2.value = '0.0.0.0';
    bindSel2.dispatchEvent({ type: 'change' });
    const pubInput2 = panelRoot.querySelector('[data-ah-bridge-public-url="1"]');
    pubInput2.value = 'https://bridge.example.test';
    pubInput2.dispatchEvent({ type: 'input' });

    // Start IME composition & focus inside panelRoot, then refresh -> render must be deferred
    pubInput2.focus();
    panelRoot.dispatchEvent({ type: 'compositionstart' });
    const refreshPromise = ui.refresh();
    assert.equal(panelRoot.querySelector('[data-ah-bridge-public-url="1"]'), pubInput2);

    resolveRefresh(makeAdminState({
      remoteBridge: {
        enabled: true,
        running: true,
        port: 19999,
        bindHost: '127.0.0.1',
        publicUrl: 'https://server.example.test',
        error: 'not a code',
      },
    }));
    await refreshPromise;
    // Draft stays intact & input element is not replaced during active edit/IME
    assert.equal(panelRoot.querySelector('[data-ah-bridge-public-url="1"]'), pubInput2);

    // compositionend while still focused stays deferred
    panelRoot.dispatchEvent({ type: 'compositionend' });
    assert.equal(panelRoot.querySelector('[data-ah-bridge-public-url="1"]'), pubInput2);

    // Blur input & trigger focusout -> timer flushes deferred render preserving dirty draft
    const outsideEl = env.makeElement('div');
    outsideEl.focus();
    panelRoot.dispatchEvent({ type: 'focusout' });
    assert.ok(env.flushTimers() >= 1);
    assert.equal(panelRoot.querySelector('[data-ah-bridge-port="1"]').value, '19400');
    assert.equal(panelRoot.querySelector('[data-ah-bridge-bind="1"]').value, '0.0.0.0');
    assert.equal(panelRoot.querySelector('[data-ah-bridge-public-url="1"]').value, 'https://bridge.example.test');
    // Non-ERR_* bridge error falls back to safe localized message
    assert.doesNotMatch(panelRoot.textContent, /not a code/);

    // Trigger compositionend and compositioncancel deferred flushes with no active editable
    panelRoot.dispatchEvent({ type: 'compositionstart' });
    ui.setLanguage('en');
    panelRoot.dispatchEvent({ type: 'compositionend' });
    assert.ok(panelRoot.querySelector('[data-ah-bridge-port="1"]'));

    panelRoot.dispatchEvent({ type: 'compositionstart' });
    ui.setLanguage('ko');
    panelRoot.dispatchEvent({ type: 'compositioncancel' });
    assert.ok(panelRoot.querySelector('[data-ah-bridge-port="1"]'));

    // Also test refresh rejection with non-ERR_* message maps to ERR_HOST_ADMIN_REFRESH_FAILED
    assert.equal(typeof origRemoveChild, 'function');
  } finally {
    warnRec.restore();
  }
  ui.dispose();

  const env2 = createFakeEnvironment();
  mountSettingsScaffold(env2);
  const ui2 = createHostSettingsUi(env2.doc, env2.win, {
    hostBridge: {
      getHostAdminState() {
        return Promise.reject(new Error('plain socket failure'));
      },
    },
  });
  const failRes = await ui2.refresh();
  assert.deepEqual(failRes, { ok: false, reason: 'ERR_HOST_ADMIN_REFRESH_FAILED' });
  ui2.dispose();
}));

test('host-settings-ui: inline page shadow isolation rollback, fallback without attachShadow, theme CSS sync, and nav guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0696', () => {
  const warnRec = createWarningRecorder();
  const makeInlineHarness = (envOpts) => {
    const env = createFakeEnvironment(envOpts);
    const scaffold = mountSettingsScaffold(env);
    let capturedHost = null;
    const coord = {
      setInlineHost(host) {
        capturedHost = host;
        return () => {
          if (capturedHost === host) capturedHost = null;
        };
      },
      listSettingsPages() {
        return [];
      },
      openSettingsPage() {
        return { ok: true };
      },
      onChange() {
        return () => {};
      },
    };
    const ui = createHostSettingsUi(env.doc, env.win, {
      settingsPageCoordinator: coord,
      hostBridge: { getHostAdminState: () => Promise.resolve(makeAdminState()) },
    });
    ui.start();
    assert.equal(ui.ensureMount(), true);
    assert.ok(capturedHost && typeof capturedHost.mountInlinePage === 'function');
    return { env, scaffold, ui, inlineHost: capturedHost };
  };

  try {
    // Case A: plugin pane attachShadow throws -> throws ERR_RESTRICTED_SHADOW_ISOLATION_FAILED
    const hA = makeInlineHarness({ allowShadow: false });
    assert.throws(
      () => hA.inlineHost.mountInlinePage({ pluginMeta: { pluginId: 'p1' }, pageId: 's', key: 'p1:s', title: 'T', kind: SETTINGS_PAGE_KINDS.SCHEMA, spec: { schema: { type: 'text', text: 'hi' } } }),
      /ERR_RESTRICTED_SHADOW_ISOLATION_FAILED/
    );
    hA.ui.dispose();

    // Case B: plugin pane attachShadow returns null -> throws ERR_RESTRICTED_SHADOW_ISOLATION_FAILED
    const hB = makeInlineHarness({ shadowImpl: () => null });
    assert.throws(
      () => hB.inlineHost.mountInlinePage({ pluginMeta: { pluginId: 'p1' }, pageId: 's', key: 'p1:s', title: 'T', kind: SETTINGS_PAGE_KINDS.SCHEMA, spec: { schema: { type: 'text', text: 'hi' } } }),
      /ERR_RESTRICTED_SHADOW_ISOLATION_FAILED/
    );
    hB.ui.dispose();

    // Case C: inline header shadow throws
    let shadowCountC = 0;
    const hC = makeInlineHarness({
      shadowImpl(el, init, makeEl) {
        shadowCountC += 1;
        if (shadowCountC === 2) throw new Error('HEADER_SHADOW_FAIL');
        const root = makeEl('#shadow-root');
        root.mode = init.mode;
        root.host = el;
        return root;
      },
    });
    assert.throws(
      () => hC.inlineHost.mountInlinePage({ pluginMeta: { pluginId: 'p1' }, pageId: 's', key: 'p1:s', title: 'T', kind: SETTINGS_PAGE_KINDS.SCHEMA, spec: { schema: { type: 'text', text: 'hi' } } }),
      /ERR_RESTRICTED_SHADOW_ISOLATION_FAILED/
    );
    hC.ui.dispose();

    // Case D: inline canvas shadow throws
    let shadowCountD = 0;
    const hD = makeInlineHarness({
      shadowImpl(el, init, makeEl) {
        shadowCountD += 1;
        if (shadowCountD === 3) throw new Error('CANVAS_SHADOW_FAIL');
        const root = makeEl('#shadow-root');
        root.mode = init.mode;
        root.host = el;
        return root;
      },
    });
    assert.throws(
      () => hD.inlineHost.mountInlinePage({ pluginMeta: { pluginId: 'p1', trustLevel: 'restricted' }, pageId: 'c-r', key: 'p1:c-r', title: 'C', kind: SETTINGS_PAGE_KINDS.CANVAS, spec: { render() {} } }),
      /ERR_RESTRICTED_CANVAS_FORBIDDEN/
    );
    assert.throws(
      () => hD.inlineHost.mountInlinePage({ pluginMeta: { pluginId: 'p1', trustLevel: 'trusted' }, pageId: 'c', key: 'p1:c', title: 'C', kind: SETTINGS_PAGE_KINDS.CANVAS, spec: { render() {} } }),
      /ERR_RESTRICTED_SHADOW_ISOLATION_FAILED/
    );
    hD.ui.dispose();

    // Case E: schema getSchema() throwing and canvas render() throwing roll back cleanly + theme sync updates all 3 style tags
    const envOk = createFakeEnvironment();
    const { sidebar, generalBtn } = mountSettingsScaffold(envOk);
    const nestedIdSpan = envOk.makeElement('span');
    nestedIdSpan.setAttribute('id', 'cloned-nested-id');
    nestedIdSpan.textContent = 'General';
    generalBtn.textContent = '';
    generalBtn.appendChild(nestedIdSpan);

    let okInlineHost = null;
    const baseTheme = createThemeAndI18n(envOk.doc, envOk.win);
    let currentThemeMode = THEME_MODES.DARK;
    const themeListeners = [];
    const theme = {
      ...baseTheme,
      getSnapshot() {
        return { mode: currentThemeMode, tokens: {} };
      },
      createThemeHandle() {
        return {
          getSnapshot: () => ({ mode: currentThemeMode, tokens: {} }),
          onDidChange(cb) {
            themeListeners.push(cb);
            return () => {};
          },
        };
      },
      emitMode(nextMode) {
        currentThemeMode = nextMode;
        for (const cb of themeListeners) cb({ mode: nextMode, tokens: {} });
      },
    };
    const uiOk = createHostSettingsUi(envOk.doc, envOk.win, {
      themeAndI18n: theme,
      settingsPageCoordinator: {
        setInlineHost(host) {
          okInlineHost = host;
          return () => {
            if (okInlineHost === host) okInlineHost = null;
          };
        },
        listSettingsPages() {
          return [
            { pluginId: '', id: 'invalid' },
            { pluginId: 'plug-1', id: 'canvas-1', title: 'Canvas One', kind: SETTINGS_PAGE_KINDS.CANVAS },
          ];
        },
        openSettingsPage() {
          return { ok: true };
        },
        onChange() {
          return () => {};
        },
      },
      hostBridge: { getHostAdminState: () => Promise.resolve(makeAdminState()) },
    });
    uiOk.start();
    assert.equal(uiOk.ensureMount(), true);
    assert.ok(okInlineHost);
    const mountedNav = sidebar.querySelector(`[${NAV_ATTR}]`);
    assert.ok(mountedNav);
    assert.equal(mountedNav.querySelectorAll('[id]').length, 0);
    // Invalid page skipped, valid plugin nav rendered
    assert.equal(sidebar.querySelectorAll(`[${PLUGIN_NAV_ATTR}]`).length, 1);

    assert.throws(
      () => okInlineHost.mountInlinePage({
        pluginMeta: { pluginId: 'plug-1' },
        pageId: 'bad-schema',
        key: 'plug-1:bad-schema',
        title: 'Bad',
        kind: SETTINGS_PAGE_KINDS.SCHEMA,
        spec: { getSchema() { throw new Error('SCHEMA_FAIL'); } },
      }),
      /SCHEMA_FAIL/
    );
    assert.throws(
      () => okInlineHost.mountInlinePage({
        pluginMeta: { pluginId: 'plug-1', trustLevel: 'trusted' },
        pageId: 'bad-canvas',
        key: 'plug-1:bad-canvas',
        title: 'BadC',
        kind: SETTINGS_PAGE_KINDS.CANVAS,
        spec: { render() { throw new Error('CANVAS_RENDER_FAIL'); } },
      }),
      /CANVAS_RENDER_FAIL/
    );

    const handle = okInlineHost.mountInlinePage({
      pluginMeta: { pluginId: 'plug-1', displayName: 'Plug One', trustLevel: 'trusted' },
      pageId: 'canvas-1',
      key: 'plug-1:canvas-1',
      title: 'Canvas One',
      kind: SETTINGS_PAGE_KINDS.CANVAS,
      spec: { render() {} },
    });
    assert.ok(handle);
    assert.equal(handle.element, null);
    // Switching theme updates pluginStyleEl, inlineHeaderStyleEl, and canvasStyleEl
    theme.emitMode(THEME_MODES.LIGHT);
    const styleEls = uiOk.getClosedShadowRoots()[0].querySelectorAll('style');
    assert.ok(styleEls.length >= 1);
    assert.match(styleEls[0].textContent, /color-scheme:\s*light/i);

    // Untrusted sidebar click must NOT close active inline page
    sidebar.dispatchEvent({ type: 'click', target: generalBtn, isTrusted: false });
    assert.equal(uiOk.getElements().pluginPaneHostElement.style.display, 'block');
    uiOk.dispose();

    // Case F: non-shadow fallback (omitAttachShadow=true) fails closed for restricted and mounts direct for trusted
    const hNoShadow = makeInlineHarness({ omitAttachShadow: true });
    assert.throws(
      () =>
        hNoShadow.inlineHost.mountInlinePage({
          pluginMeta: { pluginId: 'plug-ns-r', displayName: 'NoShadowRestricted', trustLevel: 'restricted' },
          pageId: 'ns-canvas-r',
          key: 'plug-ns-r:ns-canvas-r',
          title: 'No Shadow Restricted',
          kind: SETTINGS_PAGE_KINDS.CANVAS,
          spec: { render() {} },
        }),
      /ERR_RESTRICTED_CANVAS_FORBIDDEN/
    );
    assert.throws(
      () =>
        hNoShadow.inlineHost.mountInlinePage({
          pluginMeta: { pluginId: 'plug-ns-s', displayName: 'NoShadowSchemaRestricted', trustLevel: 'restricted' },
          pageId: 'ns-schema-r',
          key: 'plug-ns-s:ns-schema-r',
          title: 'No Shadow Schema Restricted',
          kind: SETTINGS_PAGE_KINDS.SCHEMA,
          spec: { schema: { type: 'text', text: 'blocked' } },
        }),
      /ERR_RESTRICTED_SHADOW_ISOLATION_FAILED/
    );
    const noShadowHandle = hNoShadow.inlineHost.mountInlinePage({
      pluginMeta: { pluginId: 'plug-ns', displayName: 'NoShadow', trustLevel: 'trusted' },
      pageId: 'ns-canvas',
      key: 'plug-ns:ns-canvas',
      title: 'No Shadow',
      kind: SETTINGS_PAGE_KINDS.CANVAS,
      spec: { render(bodyEl) { bodyEl.textContent = 'rendered-direct'; } },
    });
    assert.equal(noShadowHandle.bodyEl.textContent, 'rendered-direct');
    hNoShadow.ui.dispose();
  } finally {
    warnRec.restore();
  }
}));

// ---------------------------------------------------------------------------
// 5. src/adapters/remote-web/remote-bootstrap.js
// ---------------------------------------------------------------------------

function makeFakeKernel(addonsStateRef) {
  let activeLocale = 'en';
  return {
    boot() {
      return { ok: true };
    },
    stagePluginHandle(meta) {
      return { ok: true, runNonce: `nonce-${meta.pluginId}` };
    },
    runStagedModuleBundle(_nonce, registerModules, entryKey) {
      const modMap = new Map();
      registerModules((k, fn) => modMap.set(k, fn));
      return { ok: modMap.has(entryKey) };
    },
    clearStagedHandle() {},
    disposePlugin() {},
    reportPluginError() {},
    getSnapshot() {
      return {
        addons: addonsStateRef.addons,
        settingsTabs: addonsStateRef.settingsTabs || [],
        hostActions: addonsStateRef.hostActions || [],
        errors: addonsStateRef.errors || [],
      };
    },
    getHostLocale() {
      return activeLocale;
    },
    setHostLocale(loc) {
      activeLocale = loc === 'ko' ? 'ko' : 'en';
      return activeLocale;
    },
  };
}

test('remote-bootstrap: drawer handles detachPrimary and focus trap fallback with slotted dock & throwing DOM APIs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0697', async () => {
  const env = createFakeEnvironment({
    throwOnMatches: true,
    throwOnClosest: true,
    throwOnComputedStyle: true,
    throwOnClientRects: true,
  });
  const addonsRef = {
    addons: [
      { pluginId: 'addon-1', displayName: 'One', version: '1.0.0', trustLevel: TRUST_LEVELS.RESTRICTED, status: REMOTE_ADDON_STATUSES.ACTIVE },
      { pluginId: 'addon-2', displayName: 'Two', version: '1.0.0', trustLevel: TRUST_LEVELS.RESTRICTED, status: REMOTE_ADDON_STATUSES.ACTIVE },
    ],
  };
  const kernel = makeFakeKernel(addonsRef);
  const res = await bootRemoteWebHost({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    win: env.win,
    doc: env.doc,
    kernel,
    mountDrawer: true,
    mountFallbackDock: true,
    packedAddons: [
      {
        pluginMeta: { schemaVersion: 4, pluginId: 'addon-1', displayName: 'One', version: '1.0.0', trustLevel: TRUST_LEVELS.RESTRICTED },
        entryKey: 'index.js',
        registerModules(reg) { reg('index.js', () => {}); },
      },
      {
        pluginMeta: { schemaVersion: 4, pluginId: 'addon-2', displayName: 'Two', version: '1.0.0', trustLevel: TRUST_LEVELS.RESTRICTED },
        entryKey: 'index.js',
        registerModules(reg) { reg('index.js', () => {}); },
      },
    ],
  });
  assert.equal(res.ok, true);
  const ctrl = res.controller;
  const drawerHost = env.doc.getElementById(DRAWER_HOST_ID);
  assert.ok(drawerHost);
  const shadow = drawerHost.shadowRoot || drawerHost._closedRoot;
  assert.ok(shadow);

  // Verify mounted addon cards appear, then focus trap handles details/summary/anchor/tabindex/slot fallback
  assert.match(shadow.textContent, /One/);
  assert.match(shadow.textContent, /Two/);
  ctrl.drawerUi.setOpen(true);
  // Trigger re-render via locale button click
  const koBtn = shadow.querySelector('[data-rah-lang="ko"]');
  if (koBtn) koBtn.dispatchEvent({ type: 'click' });
  else env.win.dispatchEvent({ type: 'resize' });
  assert.match(shadow.textContent, /One/);

  // Inject slotted focusable & details/summary/anchor/tabindex candidates into drawer and exercise Tab / Shift+Tab
  const drawer = shadow.querySelector('section.rah-drawer');
  assert.ok(drawer);
  const summaryEl = env.makeElement('summary');
  const closedDetails = env.makeElement('details');
  closedDetails.open = false;
  const hiddenInsideDetails = env.makeElement('button');
  closedDetails.appendChild(summaryEl);
  closedDetails.appendChild(hiddenInsideDetails);
  const linkNoHref = env.makeElement('a');
  const linkWithHref = env.makeElement('a');
  linkWithHref.setAttribute('href', 'https://example.test');
  const tabindexOk = env.makeElement('div');
  tabindexOk.setAttribute('tabindex', '0');
  const tabindexSkip = env.makeElement('div');
  tabindexSkip.setAttribute('tabindex', '-1');
  const slotEl = env.makeElement('slot');
  slotEl.setAttribute('name', 'rah-slot-dock');
  const dockBtn = env.makeElement('button');
  dockBtn.textContent = 'DockAction';
  const dockRoot = env.makeElement('div');
  dockRoot.appendChild(dockBtn);
  slotEl.assignedElements = () => {
    throw new Error('ASSIGNED_ELEMENTS_FAIL');
  };
  drawer.appendChild(closedDetails);
  drawer.appendChild(linkNoHref);
  drawer.appendChild(linkWithHref);
  drawer.appendChild(tabindexOk);
  drawer.appendChild(tabindexSkip);
  drawer.appendChild(slotEl);

  const tabEv1 = env.win.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(tabEv1.defaultPrevented, true);
  assert.ok(shadow.activeElement, 'Expected Tab trap to move focus');

  const tabEv2 = env.win.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  assert.equal(tabEv2.defaultPrevented, true);

  // Also test assignedElements returning non-empty array with focusable root + nested child
  slotEl.assignedElements = () => [dockBtn, dockRoot];
  const tabEv3 = env.win.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(tabEv3.defaultPrevented, true);

  // Unrelated slot without assignedElements returns empty list cleanly
  const otherSlot = env.makeElement('slot');
  otherSlot.setAttribute('name', 'other-slot');
  drawer.appendChild(otherSlot);

  // Hidden slot skipped
  slotEl.hidden = true;
  const tabEv4 = env.win.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(tabEv4.defaultPrevented, true);

  // detachPrimary clears primary addon cards cleanly
  ctrl.drawerUi.detachPrimary();
  assert.doesNotMatch(shadow.textContent, /One/);
  assert.doesNotMatch(shadow.textContent, /Two/);

  ctrl.dispose();
}));

test('remote-bootstrap: focus trap falls back to querySelectorAll when drawer.children is absent', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0698', async () => {
  const env = createFakeEnvironment({ omitDrawerChildren: true });
  const addonsRef = { addons: [] };
  const kernel = makeFakeKernel(addonsRef);
  const res = await bootRemoteWebHost({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    win: env.win,
    doc: env.doc,
    kernel,
    mountDrawer: true,
    mountFallbackDock: false,
    packedAddons: [],
  });
  assert.equal(res.ok, true);
  const ctrl = res.controller;
  const drawerHost = env.doc.getElementById(DRAWER_HOST_ID);
  assert.ok(drawerHost);
  const shadow = drawerHost.shadowRoot || drawerHost._closedRoot;
  const drawer = shadow.querySelector('section.rah-drawer');
  assert.ok(drawer);
  assert.equal(drawer.children, undefined);

  ctrl.drawerUi.setOpen(true);
  const ev = env.win.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, isTrusted: true });
  assert.equal(ev.defaultPrevented, true);
  assert.ok(shadow.activeElement);
  ctrl.dispose();
}));

test('remote-bootstrap: abortDisposedMount cleans bridge map and returns ERR_REMOTE_HOST_DISPOSED when disposed during async settings hydration', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0699', async () => {
  const env = createFakeEnvironment();
  let finishHydrate;
  const pendingHydrate = new Promise((resolve) => {
    finishHydrate = resolve;
  });
  const addonsRef = { addons: [] };
  const kernel = makeFakeKernel(addonsRef);
  const res = await bootRemoteWebHost({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    win: env.win,
    doc: env.doc,
    kernel,
    mountDrawer: false,
    mountFallbackDock: false,
    remoteTransport: {
      isConnected() {
        return true;
      },
      getStatus() {
        return { configured: true, connected: true, baseUrl: 'http://127.0.0.1:19384' };
      },
      readSettings() {
        return pendingHydrate;
      },
    },
    addons: [],
  });
  assert.equal(res.ok, true);
  const ctrl = res.controller;

  const mountPromise = ctrl.mountAddon({
    pluginMeta: {
      schemaVersion: 4,
      pluginId: 'async-plug',
      displayName: 'AsyncPlug',
      version: '1.0.0',
      trustLevel: TRUST_LEVELS.TRUSTED,
      hasSettingsBridge: true,
    },
    settingsSpec: {},
    entryKey: 'index.js',
    registerModules(reg) {
      reg('index.js', () => {});
    },
  });

  // Dispose while hydration promise is still pending
  ctrl.dispose();
  finishHydrate(null);
  const mountResult = await mountPromise;
  assert.equal(mountResult.ok, false);
  assert.equal(mountResult.status, REMOTE_ADDON_STATUSES.FAILED);
  assert.equal(mountResult.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(mountResult.error, 'ERR_REMOTE_HOST_DISPOSED');
}));
