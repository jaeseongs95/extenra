'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createStorageV3,
  createThemeAndI18n,
  createServiceBus,
  createRegionObserver,
  createFakeDom,
} = require('./v35-framework-apis.helpers');
veridgerKind('UNIT');

test('TC-V35-02: storage-v3 compareAndSet/has/getQuota, theme-i18n tokens/createTranslator, service-bus host-only/whenReady/onDidChange, regionObserver', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0174', async () => {
  // 1. storage-v3
  const f1 = createFakeDom();
  const f2 = createFakeDom();
  try {
  const { win } = f1;
  const s3 = createStorageV3(win, { storageKeyPrefix: 'test:v35:' });
  const store = s3.createPluginStorage('p1', { maxBytes: 256 });
  assert.equal(await store.has('k1'), false);
  const cas1 = await store.compareAndSet('k1', undefined, { v: 1 });
  assert.equal(cas1, true);
  assert.equal((await store.get('k1')).v, 1);
  assert.equal(await store.has('k1'), true);

  await assert.rejects(() => store.compareAndSet('k1', { v: 999 }, { v: 2 }), /ERR_STORAGE_CONFLICT/);

  const cas2 = await store.compareAndSet('k1', { v: 1 }, { v: 2 });
  assert.equal(cas2, true);
  assert.equal((await store.get('k1')).v, 2);

  await assert.rejects(() => store.compareAndSet('', undefined, 1), /ERR_INVALID_STORAGE_KEY/);

  const quota = await store.getQuota();
  assert.equal(quota.maxBytes, 256);
  assert.equal(quota.keyCount, 1);
  assert.ok(quota.usedBytes > 0 && quota.remainingBytes < 256);

  // 2. theme-i18n new tokens & createTranslator
  const { doc, win: tWin } = f2;
  const ti = createThemeAndI18n(doc, tWin, { initialLocale: 'en', initialTheme: 'dark' });
  const disposers = [];
  const themeH = ti.createThemeHandle((d) => disposers.push(d));
  const tokensCss = themeH.getTokenCss();
  for (const tok of ['--ag-surface-alt:', '--ag-hover-bg:', '--ag-accent-subtle:', '--ag-danger-subtle:', '--ag-success-subtle:', '--ag-warning-subtle:']) {
    assert.ok(tokensCss.includes(tok), `Missing theme token ${tok}`);
  }
  const i18n = ti.createI18nHandle((d) => disposers.push(d));
  assert.equal(i18n.getLanguage(), 'en');
  const t = i18n.createTranslator({
    en: { greet: 'Hello {{name}}', onlyEn: 'English' },
    ko: { greet: '안녕하세요 {{name}}' },
  });
  assert.equal(t('greet', { name: 'AGY' }), 'Hello AGY');
  assert.equal(t('missing.key'), 'missing.key');
  assert.equal(i18n.setLocale('ko'), 'ko');
  assert.equal(i18n.getLanguage(), 'ko');
  assert.equal(t('greet', { name: 'AGY' }), '안녕하세요 AGY');
  assert.equal(t('onlyEn'), 'English');
  for (const d of disposers) d();

  // 3. service-bus host-only + onDidChange + whenReady
  const sb = createServiceBus();
  const events = [];
  const unsub = sb.onDidChange('consumer', 'provider.svc', (ev) => events.push(ev));
  assert.equal(await sb.whenReady('consumer', 'provider.missing', { timeoutMs: 25 }), false);

  const waitPromise = sb.whenReady('consumer', 'provider.svc', { timeoutMs: 500 });
  const h = sb.provide({ pluginId: 'provider', permissions: { services: { provide: [{ name: 'provider.svc', allowedCallers: ['*'] }] } } }, 'provider.svc', { ping: () => 'pong' });
  assert.equal(await waitPromise, true);
  assert.equal(await sb.whenReady('consumer', 'provider.svc', { timeoutMs: 50 }), true);

  // host-only visibility
  sb.provide(
    { pluginId: 'hostp', permissions: { services: { provide: [{ name: 'hostp.svc', allowedCallers: ['*'] }] } } },
    'hostp.svc',
    { info: () => 'secret-host' },
    { visibility: 'host-only' }
  );
  assert.equal(sb.has('other-plugin', 'hostp.svc'), false);
  assert.equal(sb.list('other-plugin').some((s) => s.name === 'hostp.svc'), false);
  assert.equal(sb.getInternalService('hostp.svc').impl.info(), 'secret-host');

  h.dispose();
  unsub();
  assert.equal(events.length, 2);
  assert.equal(events[0].available, true);
  assert.equal(events[1].available, false);

  // service-bus whenReady abort signal & validation guards & disposePlugin listener cleanup
  assert.throws(() => sb.onDidChange('consumer', '', () => {}), /ERR_INVALID_SERVICE_NAME/);
  assert.throws(() => sb.onDidChange('consumer', 'a.b', null), /ERR_INVALID_SERVICE_LISTENER/);
  assert.throws(() => sb.whenReady('consumer', ''), /ERR_INVALID_SERVICE_NAME/);
  const preSigAc = new AbortController();
  preSigAc.abort();
  assert.equal(await sb.whenReady('consumer', 'provider.never', { signal: preSigAc.signal }), false);
  const midSigAc = new AbortController();
  const midWaitP = sb.whenReady('consumer', 'provider.never2', { signal: midSigAc.signal, timeoutMs: 2000 });
  midSigAc.abort();
  assert.equal(await midWaitP, false);
  sb.onDidChange('leaked-consumer', 'provider.topic', () => {});
  sb.disposePlugin('leaked-consumer');

  // 4. region-observer observeMutations
  const target = doc.createElement('div');
  target.setAttribute('data-ro-target', '1');
  const ignoredEl = doc.createElement('div');
  ignoredEl.setAttribute('data-addon-host-no-translate', 'true');
  target.appendChild(ignoredEl);
  doc.body.appendChild(target);

  let fakeMoInstance = null;
  tWin.MutationObserver = class MockMO {
    constructor(cb) {
      this._cb = cb;
      fakeMoInstance = this;
    }
    observe() {}
    takeRecords() {
      return [{ type: 'childList', target: doc.body }];
    }
    disconnect() {
      this.disconnected = true;
    }
    emit(records) {
      this._cb(records);
    }
  };
  const ro = createRegionObserver(doc, tWin);
  const batches = [];
  const obsHandle = ro.observeMutations(
    'p1',
    target,
    (recs) => batches.push(recs),
    { debounceMs: 0, ignoreHostOwned: true }
  );
  fakeMoInstance.emit([{ target: ignoredEl }, { target }]);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 1);
  assert.equal(obsHandle.takeRecords().length, 1);

  obsHandle.pauseWhile(() => {
    fakeMoInstance.emit([{ target }]);
  });
  assert.equal(batches.length, 1);

  // Selector string + debounced timer + ignoreHostOwned: false + pauseWhile(null) + disconnect cancels debounce + no MutationObserver
  const debouncedBatches = [];
  const selHandle = ro.observeMutations('p2', '[data-ro-target="1"]', (recs) => debouncedBatches.push(recs), {
    debounceMs: 10,
    ignoreHostOwned: false,
  });
  assert.equal(selHandle.pauseWhile(null), undefined);
  fakeMoInstance.emit([{ target: ignoredEl }]);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(debouncedBatches.length, 1);

  const cancelHandle = ro.observeMutations('p2', target, (recs) => debouncedBatches.push(recs), { debounceMs: 50 });
  fakeMoInstance.emit([{ target }]);
  cancelHandle.disconnect();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(debouncedBatches.length, 1);

  ro.observeMutations('p2', null, () => {});
  ro.disposePluginObservers('p1');
  ro.disposePluginObservers('p2');

  const SavedMO = globalThis.MutationObserver;
  globalThis.MutationObserver = undefined;
  try {
    const noMoRo = createRegionObserver(doc, {});
    const noMoH = noMoRo.observeMutations('p3', target, () => {});
    assert.deepEqual(noMoH.takeRecords(), []);
    noMoRo.disposePluginObservers('p3');
  } finally {
    globalThis.MutationObserver = SavedMO;
  }
  } finally {
    f1.dispose();
    f2.dispose();
  }
}));
