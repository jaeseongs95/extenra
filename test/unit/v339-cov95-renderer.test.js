'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  promiseSafe,
  HOST_LOCALE_STORAGE_KEY,
  normalizeHostLocale,
  buildTokenCss,
  createThemeAndI18n,
  createPlacementEngine,
  createStatusItemRegistry,
  createToastAndDialogManager,
  createSurfaceGeometry,
  SECTION_STYLE_ATTR,
  SECTION_GROUP_ATTR,
  SECTION_BTN_ATTR,
  createSectionActionRegistry,
  createFullMockDom,
} = require('./v339-cov95-renderer.helpers');
veridgerKind('UNIT');

test('TC-COV95-R01: promise-safe non-extensible species safety, hardened finally, attachNativePromiseHandlers, observeAsyncValue, safeResolveAndThen', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0159', async () => {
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
}));

test('TC-COV95-R02: theme-i18n covers locale normalization, RGB/className/matchMedia detection, media change, storage sync, translate interpolation, and dispose errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0160', () => {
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
}));

test('TC-COV95-R03: placement-engine covers drawer styles, ResizeObserver, RAF cancel/fire, onUpdate error isolation, and fallback geometry', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0161', () => {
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
}));

test('TC-COV95-R04: status-item-registry covers fallback clicks, shadow theme, extraNoTranslateAttrs, delegation sync/removeItem, and validation errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0162', () => {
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
}));

test('TC-COV95-R05: toast-manager covers shadow toast actions/close, confirm & prompt dialogs, IME/Enter, cancel, portal claim, and disposePlugin', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0163', async () => {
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
}));

test('TC-COV95-R07: surface-geometry covers clientWidth fallback, invalid rects, querySelector fallback, top/bottom chrome subtraction, and anchor-container', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0164', () => {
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
}));

test('TC-COV95-REN-01: section-action-registry covers shield attrs, existing style reuse, heading/sibling row mounts, order tie-break, dedup, click args, observer errors, and invoke error isolation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0165', () => {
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
}));
