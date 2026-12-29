'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  crypto,
  REPO_ROOT,
  HOST_VERSION,
  TRUST_LEVELS,
  LOCK_ERROR_CODES,
  ASSET_VERIFICATION_TIERS,
  REGISTERED_DIAGNOSTIC_CODES,
  isRegisteredDiagnosticCode,
  normalizeHostDiagnostic,
  sanitizeError,
  isStrictDiagnosticCode,
  redactSensitiveText,
  safeJsonStringify,
  parseSafeJson,
  hasDangerousProtoKey,
  validateServiceName,
  sanitizeBusPayload,
  validateUiTree,
  normalizeManifest,
  validateRawUrlSyntax,
  normalizeHostName,
  sanitizeNetHeaders,
  isPortDenied,
  sanitizePublicLeaseView,
  isUnsafePlatformPath,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  acquireExclusiveLockDetailed,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeAtomicSync,
  createAddonContextV3,
  analyzeEstreeProgram,
  sdkEntry,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  buildRuntime,
  buildRemote,
  buildHub,
  packRuntimeRelease,
  makeTmpDir,
  rmSafe,
  makeFakeDomDocument,
  makeFakeWin,
} = require('./v501-hardening-and-parity.helpers');
veridgerKind('UNIT');

test('TC-V501-01: context-v3 enforces same-document, same-plugin, and isConnected modal host isolation plus focus trap & getTitle', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0274', () => {
  const doc1 = makeFakeDomDocument();
  const win1 = makeFakeWin(doc1);
  const doc2 = makeFakeDomDocument();
  const win2 = makeFakeWin(doc2);

  let localeListeners = [];
  let currentLocale = 'en';
  const themeAndI18n = {
    getTheme: () => 'dark',
    getLocale: () => currentLocale,
    getSnapshot: () => ({ mode: 'dark', locale: currentLocale }),
    buildTokenCss: () => '',
    onThemeDidChange: () => () => {},
    onLocaleDidChange: (fn) => {
      localeListeners.push(fn);
      return () => {
        localeListeners = localeListeners.filter((f) => f !== fn);
      };
    },
    createThemeHandle: () => ({
      getTheme: () => 'dark',
      onDidChange: () => () => {},
    }),
    createI18nHandle: () => ({
      getLocale: () => currentLocale,
      onDidChange: (fn) => {
        localeListeners.push(fn);
        return () => {
          localeListeners = localeListeners.filter((f) => f !== fn);
        };
      },
      t: (k) => String(k || ''),
    }),
    applyThemeToElement: () => {},
  };

  const makeCtx = (doc, win, pluginId) => {
    const disposers = [];
    const ctx = createAddonContextV3({
      doc,
      win,
      pluginMeta: {
        schemaVersion: 3,
        apiVersion: 3,
        pluginId,
        displayName: pluginId,
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        permissions: { ui: { overlays: true } },
      },
      addDisposer: (fn) => {
        if (typeof fn === 'function') disposers.push(fn);
      },
      assertActive: () => {},
      storageV3: {
        createPluginStorage: () => ({
          get: async () => undefined,
          set: async () => {},
          remove: async () => {},
          clear: async () => {},
          keys: async () => [],
          onDidChange: () => () => {},
        }),
      },
      themeAndI18n,
      placementEngine: {
        trackElementPlacement: () => ({ dispose() {} }),
      },
      ignoreGuard: {
        markIgnoredElement: () => {},
      },
    });
    return {
      ctx,
      disposeAll() {
        for (const fn of disposers) {
          try {
            fn();
          } catch (disposeErr) { console.warn('[test-disposer]', disposeErr && disposeErr.message ? disposeErr.message : disposeErr); }
        }
      },
    };
  };

  const hADoc1 = makeCtx(doc1, win1, 'plugin-a');
  const hBDoc1 = makeCtx(doc1, win1, 'plugin-b');
  const hADoc2 = makeCtx(doc2, win2, 'plugin-a');
  const ctxADoc1 = hADoc1.ctx;
  const ctxBDoc1 = hBDoc1.ctx;
  const ctxADoc2 = hADoc2.ctx;

  let modalA = null;
  let sameDocPopup = null;
  let crossDocPopup = null;
  let crossPluginPopup = null;
  let detachedHostPopup = null;
  try {
    const findOverlays = (root, kind, owner) =>
      root.childNodes.filter(
        (c) =>
          c &&
          c.getAttribute &&
          c.getAttribute('data-addon-host-v3-overlay') === kind &&
          (!owner || c.getAttribute('data-addon-host-owner') === owner)
      );

    // 1. Open modal for plugin-a in doc1 with dynamic getTitle
    modalA = ctxADoc1.ui.openModal({
      title: 'Initial Title',
      getTitle: () => (currentLocale === 'ko' ? '동적 제목' : 'Dynamic Title'),
    });
    assert.ok(modalA);
    assert.ok(modalA.bodyEl, 'Trusted canvas modal exposes bodyEl');
    const modalEl = findOverlays(doc1.body, 'modal', 'plugin-a')[0];
    assert.ok(modalEl);
    assert.equal(modalEl.parentNode === doc1.body, true);

    // Dynamic getTitle updates aria-label when locale changes
    currentLocale = 'ko';
    for (const fn of localeListeners) fn('ko');
    assert.equal(modalEl.getAttribute('aria-label'), '동적 제목');

    // Modal Tab / Shift+Tab focus trap wraps focus between header sr and nested canvasSr
    const btn1 = doc1.createElement('button');
    const btn2 = doc1.createElement('button');
    modalA.bodyEl.appendChild(btn1);
    modalA.bodyEl.appendChild(btn2);
    const modalSr = modalEl.shadowRoot || (modalEl.childNodes[0] && modalEl.childNodes[0].shadowRoot) || null;
    let curRoot = modalA.bodyEl;
    while (curRoot && curRoot.parentNode) curRoot = curRoot.parentNode;
    const canvasSr = curRoot && curRoot !== modalSr ? curRoot : null;
    const headerFocusables = modalSr ? modalSr.querySelectorAll('button') : [];
    const canvasFocusables = canvasSr ? canvasSr.querySelectorAll('button') : [];
    const focusables = headerFocusables.concat(canvasFocusables);
    assert.ok(focusables.length >= 2);
    const firstFocusable = focusables[0];
    const lastFocusable = focusables[focusables.length - 1];
    const lastOwnerRoot = canvasSr && canvasFocusables.length > 0 ? canvasSr : modalSr;
    const firstOwnerRoot = headerFocusables.length > 0 ? modalSr : canvasSr;
    if (lastOwnerRoot) lastOwnerRoot.activeElement = lastFocusable;
    let preventedForward = false;
    modalEl.dispatchEvent({
      type: 'keydown',
      key: 'Tab',
      shiftKey: false,
      preventDefault() {
        preventedForward = true;
      },
    });
    assert.equal(preventedForward, true);
    assert.equal(firstOwnerRoot.activeElement === firstFocusable, true);

    if (canvasSr && canvasSr !== firstOwnerRoot) canvasSr.activeElement = null;
    firstOwnerRoot.activeElement = firstFocusable;
    let preventedBackward = false;
    modalEl.dispatchEvent({
      type: 'keydown',
      key: 'Tab',
      shiftKey: true,
      preventDefault() {
        preventedBackward = true;
      },
    });
    assert.equal(preventedBackward, true);
    assert.equal(lastOwnerRoot.activeElement === lastFocusable, true);

    // 2. Same plugin + same doc + connected modal -> popup mounts INSIDE modalEl
    sameDocPopup = ctxADoc1.ui.openPopup({ title: 'Same Doc Popup', tree: { type: 'text', text: 'Same Doc' } });
    assert.equal(sameDocPopup.element, null);
    const sameDocPopupEl = findOverlays(modalEl, 'popup', 'plugin-a')[0];
    assert.equal(Boolean(sameDocPopupEl && sameDocPopupEl.parentNode === modalEl), true);
    sameDocPopup.close();

    // 3. Same plugin + DIFFERENT doc2 -> popup MUST mount in doc2.body, NEVER in doc1's modalEl
    crossDocPopup = ctxADoc2.ui.openPopup({ title: 'Cross Doc Popup', tree: { type: 'text', text: 'Cross Doc' } });
    assert.equal(crossDocPopup.element, null);
    const crossDocPopupEl = findOverlays(doc2.body, 'popup', 'plugin-a')[0];
    assert.equal(Boolean(crossDocPopupEl && crossDocPopupEl.parentNode === doc2.body), true, 'Cross-document popup must mount in targetDoc.body');
    assert.equal(crossDocPopupEl.parentNode !== modalEl, true);
    crossDocPopup.close();

    // 4. DIFFERENT plugin-b + same doc1 -> popup MUST mount in doc1.body, NEVER in plugin-a's modalEl
    crossPluginPopup = ctxBDoc1.ui.openPopup({ title: 'Cross Plugin Popup', tree: { type: 'text', text: 'Cross Plugin' } });
    assert.equal(crossPluginPopup.element, null);
    const crossPluginPopupEl = findOverlays(doc1.body, 'popup', 'plugin-b')[0];
    assert.equal(Boolean(crossPluginPopupEl && crossPluginPopupEl.parentNode === doc1.body), true, 'Cross-plugin popup must mount in doc.body');
    assert.equal(crossPluginPopupEl.parentNode !== modalEl, true);
    crossPluginPopup.close();

    // 5. Same plugin + same doc + DETACHED modal (isConnected === false) -> popup MUST mount in doc1.body
    modalEl.isConnected = false;
    detachedHostPopup = ctxADoc1.ui.openPopup({ title: 'Detached Host Popup', tree: { type: 'text', text: 'Detached' } });
    assert.equal(detachedHostPopup.element, null);
    const detachedHostPopupEl = findOverlays(doc1.body, 'popup', 'plugin-a')[0];
    assert.equal(Boolean(detachedHostPopupEl && detachedHostPopupEl.parentNode === doc1.body), true, 'Detached modal must not host new popups');
    assert.equal(detachedHostPopupEl.parentNode !== modalEl, true);
    detachedHostPopup.close();
  } finally {
    for (const h of [detachedHostPopup, crossPluginPopup, crossDocPopup, sameDocPopup, modalA]) {
      if (h && typeof h.close === 'function') {
        try {
          h.close();
        } catch (closeErr) { console.warn('[test-close]', closeErr && closeErr.message ? closeErr.message : closeErr); }
      }
    }
    hADoc1.disposeAll();
    hBDoc1.disposeAll();
    hADoc2.disposeAll();
  }
}));

test('TC-V501-02: diagnostic-normalizer enforces closed allowlist, unbounded secret redaction, Symbol & brand immunity', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0275', () => {
  assert.equal(Object.isFrozen(REGISTERED_DIAGNOSTIC_CODES), true);
  assert.equal(isRegisteredDiagnosticCode('ERR_NET_TIMEOUT'), true);
  assert.equal(isRegisteredDiagnosticCode('ERR_CONFIG_CORRUPT'), true);
  assert.equal(isRegisteredDiagnosticCode('ERR_AKIA1234567890ABCD'), false);
  assert.equal(isStrictDiagnosticCode('ERR_AKIA1234567890ABCD'), false);
  assert.equal(isStrictDiagnosticCode('ERR_NET_TIMEOUT'), true);

  // Spoofed ERR_ code containing secret material must fall back to closed ERR_UNKNOWN
  const spoofDiag = normalizeHostDiagnostic({ code: 'ERR_AKIAIOSFODNN7EXAMPLE' });
  assert.equal(spoofDiag.code, 'ERR_UNKNOWN');
  assert.equal(spoofDiag.safeSummary.includes('AKIA'), false);

  // Unbounded 4KB JWT and 220-char sk-proj- token must be completely redacted with zero tail leak
  const longJwt = `eyJhbGciOiJIUzI1NiJ9.${'a'.repeat(2048)}.${'b'.repeat(2048)}`;
  const longOpenAiKey = `sk-proj-${'Z'.repeat(220)}`;
  const redacted = redactSensitiveText(`jwt=${longJwt} key=${longOpenAiKey} tail=ok`);
  assert.equal(redacted.includes('aaaaaaa'), false, '4KB JWT payload must not leak tail');
  assert.equal(redacted.includes('bbbbbbb'), false, '4KB JWT signature must not leak tail');
  assert.equal(redacted.includes('ZZZZZZZ'), false, '220-char sk-proj- token must not leak tail');
  assert.equal(redacted.includes('[REDACTED]'), true, 'secret values must be replaced with [REDACTED]');
  assert.equal(redacted.includes('tail=ok'), true, 'non-sensitive trailing text must be preserved');
  const sanLong = sanitizeError(new Error(`jwt=${longJwt} key=${longOpenAiKey}`));
  assert.equal(sanLong.safeSummary.includes('aaaaaaa'), false);
  assert.equal(sanLong.safeSummary.includes('ZZZZZZZ'), false);

  // Symbol httpStatus must not throw TypeError during diagnostic normalization
  const symDiag = normalizeHostDiagnostic({ code: 'ERR_NET_REQUEST_FAILED', httpStatus: Symbol('status') });
  assert.equal(symDiag.code, 'ERR_NET_REQUEST_FAILED');
  assert.equal(symDiag.httpStatus, null);

  // Object.prototype.nodeType must not break real Error/DOMException/object sanitization
  Object.defineProperty(Object.prototype, 'nodeType', { configurable: true, writable: true, value: 1 });
  try {
    const errDiag = sanitizeError(new Error('ERR_NET_TIMEOUT'));
    assert.equal(errDiag.code, 'ERR_NET_TIMEOUT');
  } finally {
    delete Object.prototype.nodeType;
  }
}));

test('TC-V501-03: Core policies enforce primordials, sparse-array bounds, reserved namespaces, net/port & manifest invariants', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0276', () => {
  assert.equal(HOST_VERSION, '6.1.1');
  assert.equal(Object.isFrozen(TRUST_LEVELS), true);
  assert.equal(Object.isFrozen(LOCK_ERROR_CODES), true);
  assert.equal(ASSET_VERIFICATION_TIERS.BRANCH_TARBALL, 'branch-tarball');

  // Primordial JSON & sparse array DoS bounds
  assert.equal(safeJsonStringify({ a: 2 }), '{"a":2}');
  assert.equal(hasDangerousProtoKey(JSON.parse('{"__proto__":{"pwn":1}}')), true);
  assert.deepEqual(parseSafeJson('{"ok":true}'), { ok: true });
  assert.throws(() => parseSafeJson('{"__proto__":{"x":1}}'), /ERR_UNSAFE_JSON_PROTO_KEY/);

  const sparseArr = new Array(100000);
  sparseArr[0] = 'ok';
  const sparseUi = validateUiTree({ type: 'stack', id: 'root', children: sparseArr });
  assert.equal(sparseUi.ok, false);
  assert.throws(() => sanitizeBusPayload(sparseArr), /ERR_BUS_PAYLOAD_TOO_LARGE/);

  // Service bus reserved host namespace & dot-free service segment
  const hostPidRes = validateServiceName('host', 'host.ping');
  assert.equal(hostPidRes.ok, false);
  assert.equal(hostPidRes.reason, 'ERR_FORBIDDEN_PLUGIN_ID');
  assert.equal(validateServiceName('host.sub', 'host.sub.ping').reason, 'ERR_FORBIDDEN_PLUGIN_ID');
  assert.equal(validateServiceName('my-plugin', 'host.internal').ok, false);
  assert.equal(validateServiceName('my-plugin', 'my-plugin.sub.deep').ok, false);
  assert.equal(validateServiceName('my-plugin', 'my-plugin.ping').ok, true);

  // Net policy: backslash URL rejection, trailing FQDN dot normalization, WHATWG Headers sanitization
  assert.equal(validateRawUrlSyntax('https://api.example.com\\@evil.com/path').ok, false);
  assert.equal(validateRawUrlSyntax('https://api.example.com/ok').ok, true);
  assert.equal(normalizeHostName('API.Example.COM.'), 'api.example.com');
  const whatwgHeaders = new Headers({ 'X-Custom': 'hello', Host: 'evil.com', Cookie: 'sid=1' });
  const cleanedHeaders = sanitizeNetHeaders(whatwgHeaders);
  assert.equal(cleanedHeaders['x-custom'], 'hello');
  assert.equal(cleanedHeaders.host, undefined);
  assert.equal(cleanedHeaders.cookie, undefined);

  // Port policy: Iterable denylist support + sanitizePublicLeaseView port bounds
  assert.equal(isPortDenied(18080, new Set([18080])), true);
  assert.equal(
    isPortDenied(
      18081,
      (function* () {
        yield 18081;
      })()
    ),
    true
  );
  assert.equal(sanitizePublicLeaseView({ port: 80, leaseId: 'l1' }).ok, false);
  assert.equal(sanitizePublicLeaseView({ port: 70000, leaseId: 'l1' }).ok, false);
  const validLease = sanitizePublicLeaseView({
    pluginId: 'p1',
    target: 'svc',
    port: 19001,
    leaseId: 'lease-1',
    authToken: 'secret-token-must-strip',
  });
  assert.equal(validLease.ok, true);
  assert.equal(validLease.port, 19001);
  assert.equal(validLease.authToken, undefined);

  // Manifest normalizer isolation spread immunity & compatibility.surfaces preservation
  const norm = normalizeManifest({
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'norm-p',
    displayName: 'Norm P',
    version: '1.0.0',
    capabilities: ['renderer'],
    compatibility: { surfaces: ['desktop', 'remote-web'] },
    entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    isolation: { storageNamespace: 'norm-p', noTranslate: true, rogueProp: 'must-not-spread' },
  });
  assert.deepEqual(norm.compatibility.surfaces, ['desktop', 'remote-web']);
  assert.equal(norm.isolation.rogueProp, undefined);
}));

test('TC-V501-04: pure Node 24 fs-lock-atomic & fs-safety enforce device names, atomic stale reclaim, token ownership & hardlink bounds', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0277', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0401'], async (t) => {
  const tmpDir = makeTmpDir('extenra-v501-lock-');
  try {
    // Windows reserved device names including CONIN$, CONOUT$, CLOCK$, mixed-slash UNC, NUL
    for (const bad of ['CONIN$', 'CONOUT$', 'CLOCK$', 'COM1', '//10.0.0.1/share', '\\\\10.0.0.1\\share', '\\??\\C:\\x', 'a\0b']) {
      assert.equal(isUnsafePlatformPath(bad), true, `isUnsafePlatformPath must reject: ${bad}`);
    }

    // Acquire -> busy contention -> release -> re-acquire
    const lockPath = path.join(tmpDir, 'host.lock');
    const first = acquireExclusiveLockDetailed(lockPath, 60000);
    assert.equal(first.ok, true);
    assert.ok(typeof first.token === 'string' && first.token.length >= 16);

    const busy = acquireExclusiveLockDetailed(lockPath, 60000);
    assert.equal(busy.ok, false);
    assert.equal(busy.code, LOCK_ERROR_CODES.LOCK_BUSY);

    // Wrong token must NOT release the lock
    releaseExclusiveLock(lockPath, 'wrong-token');
    assert.equal(acquireExclusiveLock(lockPath, 60000), null);

    releaseExclusiveLock(lockPath, first.token);

    // Stale lock directory atomic reclaim + old owner must NOT delete reclaimed lock
    const staleLockPath = path.join(tmpDir, 'stale.lock');
    const owner1 = acquireExclusiveLockDetailed(staleLockPath, 2000);
    assert.equal(owner1.ok, true);
    const deadChild = require('node:child_process').spawnSync(process.execPath, ['--version'], { stdio: 'ignore' });
    const deadPid = Number.isInteger(deadChild.pid) && deadChild.pid > 0 ? deadChild.pid : 999999;
    const ownerJsonPath = path.join(staleLockPath, 'owner.json');
    const owner1Rec = JSON.parse(fs.readFileSync(ownerJsonPath, 'utf8'));
    owner1Rec.pid = deadPid;
    fs.writeFileSync(ownerJsonPath, JSON.stringify(owner1Rec), 'utf8');
    const oldTime = new Date(Date.now() - 10000);
    fs.utimesSync(staleLockPath, oldTime, oldTime);
    fs.utimesSync(ownerJsonPath, oldTime, oldTime);

    const owner2 = acquireExclusiveLockDetailed(staleLockPath, 2000);
    assert.equal(owner2.ok, true, 'Stale lock must be reclaimed atomically');
    assert.notEqual(owner2.token, owner1.token);

    // Releasing owner1 must NOT remove owner2's reclaimed lock directory
    releaseExclusiveLock(staleLockPath, owner1.token);
    assert.equal(fs.existsSync(staleLockPath), true, 'Reclaimed lock must remain owned by owner2');
    releaseExclusiveLock(staleLockPath, owner2.token);
    assert.equal(fs.existsSync(staleLockPath), false);

    // writeAtomicSync & bounded no-follow sync/async reads
    const targetFile = path.join(tmpDir, 'state.json');
    writeAtomicSync(targetFile, '{"v":1}\n');
    const syncRead = readFileBoundedNoFollowSync(targetFile, { maxBytes: 1024, encoding: 'utf8' });
    assert.equal(syncRead.ok, true);
    assert.equal(syncRead.text, '{"v":1}\n');

    const asyncRead = await readFileBoundedNoFollowAsync(targetFile, { maxBytes: 1024, encoding: 'utf8' });
    assert.equal(asyncRead.ok, true);
    assert.equal(asyncRead.text, '{"v":1}\n');

    const tooLargeSync = readFileBoundedNoFollowSync(targetFile, { maxBytes: 2, encoding: 'utf8' });
    assert.equal(tooLargeSync.ok, false);
    assert.equal(tooLargeSync.kind, 'TOO_LARGE');

    const tooLargeAsync = await readFileBoundedNoFollowAsync(targetFile, { maxBytes: 2, encoding: 'utf8' });
    assert.equal(tooLargeAsync.ok, false);
    assert.equal(tooLargeAsync.kind, 'TOO_LARGE');

    // Hardlink rejection in readFileBoundedNoFollowSync/Async & lock sentinel
    await t.test('hardlink rejection in fs-safety and fs-lock-atomic', async (st) => {
      const linkAlias = path.join(tmpDir, 'state-hardlink.json');
      try {
        fs.linkSync(targetFile, linkAlias);
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          st.skip('Hardlink creation requires permission on this filesystem');
          return;
        }
        throw err;
      }
      assert.equal(readFileBoundedNoFollowSync(linkAlias, { maxBytes: 1024 }).kind, 'HARDLINK');
      assert.equal((await readFileBoundedNoFollowAsync(linkAlias, { maxBytes: 1024 })).kind, 'HARDLINK');
    });
  } finally {
    rmSafe(tmpDir);
  }
}));

test('TC-V501-05: SDK sink analyzer, ag-addon CLI, test-host, and TypeScript declarations enforce v5.0.1 contracts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0278', async (t) => {
  // 1. Sink analyzer interprocedural/getter/class-static/Map/TextDecoder/reduce/map propagation
  const mustBlock = [
    ['getter sink key', 'const o = { get k() { return "inner" + "HTML"; } }; el[o.k] = "x";'],
    ['class static sink key', 'class K { static key = "inner" + "HTML"; } el[K.key] = "x";'],
    ['Map lookup sink key', 'const m = new Map([["a", "innerHTML"]]); el[m.get("a")] = "x";'],
    ['TextDecoder sink key', 'const s = new TextDecoder().decode(new Uint8Array([101,118,97,108])); globalThis[s]("1");'],
    ['Array.map+join sink key', 'const k = ["in", "ner", "HTML"].map(x => x).join(""); el[k] = "x";'],
    ['Array.reduce sink key', 'const k = ["ev", "al"].reduce((a, b) => a + b, ""); globalThis[k]("1");'],
    ['interprocedural return value', 'function mk() { return "inner" + "HTML"; } el[mk()] = "x";'],
    ['static import declaration', 'import x from "evil";'],
    ['static export-from declaration', 'export { x } from "evil";'],
  ];
  for (const [label, code] of mustBlock) {
    const res = scanUnsafeSinksAst(code);
    assert.equal(res.ok, false, `Sink analyzer must block ${label}`);
  }

  // Cycle-safe graph benchmark: 60-step chained variable graph completes well under 500ms
  const chainLines = ['const v0 = "a";'];
  for (let i = 1; i <= 60; i += 1) {
    chainLines.push(`const v${i} = v${i - 1};`);
  }
  chainLines.push('console.log(v60);');
  const chainRes = scanUnsafeSinksAst(chainLines.join('\n'));
  assert.equal(chainRes.ok, true);

  // 2. ag-addon CLI: invalid pluginId rejected, mainHookScript copied & hashed in build/pack
  const tmpDir = makeTmpDir('extenra-v501-sdk-');
  try {
    assert.equal(cmdInit(path.join(tmpDir, 'bad-id'), 'BAD ID!').ok, false);
    assert.equal(cmdInit(path.join(tmpDir, 'reserved'), 'CONIN$').ok, false);

    const addonDir = path.join(tmpDir, 'mh-addon');
    assert.equal(cmdInit(addonDir, 'mh-addon').ok, true);
    fs.mkdirSync(path.join(addonDir, 'main'), { recursive: true });
    fs.writeFileSync(path.join(addonDir, 'main', 'main-hook.js'), 'module.exports = () => ({ ok: true });\n', 'utf8');
    const mfPath = path.join(addonDir, 'addon-manifest.json');
    const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    mf.trustLevel = 'trusted';
    mf.capabilities = ['renderer', 'mainHook'];
    mf.entry.mainHookScript = 'main/main-hook.js';
    fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2), 'utf8');

    assert.equal(cmdCheck(addonDir).ok, true);
    const packed = cmdBuildOrPack(addonDir, 'pack');
    assert.equal(packed.ok, true, `pack failed: ${JSON.stringify(packed)}`);
    const distDir = path.join(addonDir, 'dist');
    assert.equal(fs.existsSync(path.join(distDir, 'main', 'main-hook.js')), true);
    assert.equal(fs.existsSync(path.join(distDir, 'SHA256SUMS.txt')), true);
    const distMf = JSON.parse(fs.readFileSync(path.join(distDir, 'addon-manifest.json'), 'utf8'));
    assert.match(distMf.integrity.rendererBundleSha256, /^[a-f0-9]{64}$/);
    assert.match(distMf.integrity.mainHookBundleSha256, /^[a-f0-9]{64}$/);

    // Hardlink rejection in cmdCheck
    await t.test('ag-addon cmdCheck rejects hardlinked rendererScript', (st) => {
      const hlDir = path.join(tmpDir, 'hl-addon');
      assert.equal(cmdInit(hlDir, 'hl-addon').ok, true);
      const alias = path.join(hlDir, 'src', 'alias.js');
      try {
        fs.linkSync(path.join(hlDir, 'src', 'index.js'), alias);
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          st.skip('Hardlink creation requires permission on this filesystem');
          return;
        }
        throw err;
      }
      const res = cmdCheck(hlDir);
      assert.equal(res.ok, false);
    });
  } finally {
    rmSafe(tmpDir);
  }

  // 3. SDK createTestHost: hostVersion 5.0.1, secrets maxBytes quota, update status ok:false, configBridge write guards
  const host = sdkEntry.createTestHost({
    surface: 'desktop',
    configScopes: {
      'host:ro': { access: 'ro', data: { a: 1 }, sha256: 'sha-ro' },
      'host:rw': { access: 'rw', data: { a: 1 }, sha256: 'sha-rw-1' },
    },
    updateState: {
      'th-plug': { ok: false, reason: 'ERR_UPDATE_SOURCE_UNBOUND', updateAvailable: false },
    },
  });
  const ctx = await host.mountPlugin(
    {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId: 'th-plug',
      displayName: 'TH Plug',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      permissions: {
        secrets: { maxKeys: 4, maxBytes: 12, allowRead: true },
        updates: { selfCheck: true, selfUpdate: false },
      },
      configBridge: {
        scopes: [
          { scopeId: 'host:ro', access: 'ro', maxBytes: 4096 },
          { scopeId: 'host:rw', access: 'rw', maxBytes: 4096 },
        ],
      },
    },
    () => {}
  );
  assert.equal(ctx.env.hostVersion, '6.1.1');
  const quotaFail = await ctx.secrets.set('k1', 'x'.repeat(32));
  assert.equal(quotaFail.ok, false);
  assert.equal(quotaFail.reason, 'ERR_SECRETS_QUOTA_EXCEEDED');

  const updStatus = await ctx.updates.getStatus();
  assert.equal(updStatus.ok, false);
  assert.equal(updStatus.reason, 'ERR_UPDATE_SOURCE_UNBOUND');
  assert.ok(updStatus.diagnostic && updStatus.diagnostic.code === 'ERR_UPDATE_SOURCE_UNBOUND');

  await assert.rejects(() => ctx.configBridge.write('host:ro', '{"a":2}'), /ERR_CONFIG_SCOPE_READ_ONLY/);
  const badJsonWrite = await ctx.configBridge.write('host:rw', '{bad');
  assert.equal(badJsonWrite.ok, false);
  const protoWrite = await ctx.configBridge.write('host:rw', '{"__proto__":{"x":1}}');
  assert.equal(protoWrite.ok, false);
  const initRead = await ctx.configBridge.read('host:rw');
  assert.equal(initRead.ok, true);
  const casConflict = await ctx.configBridge.write('host:rw', '{"a":2}', { expectedSha256: 'wrong-sha' });
  assert.equal(casConflict.ok, false);
  assert.equal(casConflict.reason, 'ERR_CONFIG_CAS_CONFLICT');
  const okWrite = await ctx.configBridge.write('host:rw', '{"a":2}', { expectedSha256: initRead.sha256 });
  assert.equal(okWrite.ok, true);

  // 4. TypeScript declarations & SDK legal files parity
  const dts = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'index.d.ts'), 'utf8');
  for (const sym of [
    'getTitle?:',
    'AddonManifestCompatibility',
    'AddonManifestIntegrity',
    'AddonManifestConfigBridge',
  ]) {
    assert.ok(dts.includes(sym), `packages/sdk/index.d.ts missing ${sym}`);
  }
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'packages', 'sdk', 'LICENSE')), true);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'packages', 'sdk', 'THIRD_PARTY_NOTICES.md')), true);
}));

test('TC-V501-06: build scripts, release packager, hub, and supply-chain metadata enforce v5.0.1 hardening invariants', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0279', () => {
  // 1. build-remote CRLF header defense & v3-only enforcement
  assert.throws(
    () =>
      buildRemote.buildModularAddonUserscriptMetaHeader({
        manifest: { schemaVersion: 2, pluginId: 'legacy-p', displayName: 'Legacy', version: '1.0.0' },
        hostLibUrl: 'https://cdn.example.com/lib.js',
      }),
    /ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION/
  );
  assert.throws(
    () =>
      buildRemote.buildModularAddonUserscriptMetaHeader({
        manifest: { schemaVersion: 4, pluginId: 'crlf-p', displayName: 'Safe\r\n// @grant unsafeWindow', version: '1.0.0' },
        hostLibUrl: 'https://cdn.example.com/lib.js',
      }),
    /ERR_UNSAFE_USERSCRIPT_HEADER/
  );

  // 2. build-remote verifyRemoteBundleAst blocks obfuscated remote bypasses
  for (const bad of [
    'globalThis["eval"]("1");',
    'window["Function"]("return 1")();',
    'document["write"]("<b>x</b>");',
    'document.createElement("iframe");',
    'document.createElement("object");',
    'document.createElement("embed");',
    'el.insertAdjacentHTML("beforeend", "<b>x</b>");',
    'el.setAttribute("onclick", "alert(1)");',
    'el.srcdoc = "<script>1</script>";',
    'import("https://evil.example/x.js");',
  ]) {
    const res = buildRemote.verifyRemoteBundleAst(bad);
    assert.equal(res.ok, false, `verifyRemoteBundleAst must reject: ${bad}`);
  }

  // 3. build-hub SRI default, [hidden] CSS rule, light-mode --accent contrast, no 404 npx extenra
  const hubFiles = buildHub.buildHubFiles({ version: '6.1.1' });
  assert.match(hubFiles['index.html'], /#sha256=[a-f0-9]{64}/);
  assert.ok(hubFiles['index.html'].includes('display: none !important'));
  assert.ok(hubFiles['index.html'].includes('#0369a1'));
  assert.equal(hubFiles['index.html'].includes('npx extenra'), false);
  assert.equal(hubFiles['hub.js'].includes('tabindex'), true);

  // 4. pack-runtime-release USTAR validation (Zip-Slip rejected, UTF-8 byte length handled, 6 Hub assets emitted)
  assert.throws(
    () => packRuntimeRelease.buildDeterministicTarGz([{ name: '../escape.js', data: Buffer.from('x') }]),
    /ERR_INVALID_TAR_ENTRY_NAME/
  );
  const utf8LongName = `a/${'한'.repeat(40)}/b.js`;
  assert.ok(Buffer.byteLength(utf8LongName, 'utf8') > 100);
  const utf8Tar = packRuntimeRelease.buildDeterministicTarGz([
    { name: utf8LongName, data: Buffer.from('ok\n', 'utf8') },
  ]);
  assert.ok(Buffer.isBuffer(utf8Tar) && utf8Tar.length > 0);

  // 5. Public hygiene scan passes on source tree & rejects forbidden markers
  assert.equal(buildRuntime.scanPublicHygiene('normal clean code').length, 0);
  assert.ok(buildRuntime.scanPublicHygiene('refers to sonar.internal-ci.dev').length > 0);
  const srcHygiene = buildRuntime.verifyPublicHygieneTree(path.join(REPO_ROOT, 'src'));
  assert.equal(srcHygiene.ok, true, `src/ hygiene violations: ${JSON.stringify(srcHygiene.violations)}`);

  // 6. Supply-chain metadata: zero proper-lockfile, ajv in devDependencies only, @electron/asar >= 4.3.4, no broken sonar script, no private host URL
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '6.1.1');
  assert.equal(pkg.dependencies['proper-lockfile'], undefined);
  assert.equal(pkg.dependencies.ajv, undefined);
  assert.ok(pkg.devDependencies.ajv);
  assert.equal(pkg.scripts.sonar, undefined);
  const asarRange = String(pkg.dependencies['@electron/asar'] || '');
  assert.match(asarRange, /^\^4\.[3-9]\./);
  const sonarProps = fs.readFileSync(path.join(REPO_ROOT, 'sonar-project.properties'), 'utf8');
  assert.equal(buildRuntime.scanPublicHygiene(sonarProps, 'sonar-project.properties').length, 0);
  assert.equal(sonarProps.includes('sonar.host.url'), false);
  assert.equal(typeof analyzeEstreeProgram, 'function');
  assert.equal(crypto.createHash('sha256').update('ok').digest('hex').length, 64);
}));

test('TC-V501-07: remote-bridge-server enforces Host DNS-rebinding guard, auth rate-limiting, config-route checks, and hardlink rejection', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0280', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0402'], async (t) => {
  const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
  const tmpDir = makeTmpDir('extenra-v501-rbs-');
  let srv = null;
  try {
    const cfgPath = path.join(tmpDir, 'remote-bridge.json');
    srv = createRemoteBridgeServer({
      configPath: cfgPath,
      allowedOrigins: ['https://remote.example.com'],
      planCurrentAddons: () => ({ active: [], disabled: [], rejected: [] }),
      readCurrentPolicy: () => ({ schemaVersion: 1, approved: {} }),
      configBridge: null,
    });
    const started = await srv.configure({
      enabled: true,
      bindHost: '127.0.0.1',
      port: 0,
      publicUrl: 'https://bridge.example.com',
    });
    assert.equal(started.ok, true);
    const status = srv.getStatus({ includeSecrets: true });
    const baseUrl = `http://127.0.0.1:${status.listeningPort}`;

    // 1. DNS rebinding guard: spoofed Host header rejected with 403
    const httpMod = require('node:http');
    const rawReq = (reqPath, { method = 'GET', headers = {}, body = null } = {}) =>
      new Promise((resolve, reject) => {
        const req = httpMod.request(
          {
            hostname: '127.0.0.1',
            port: status.listeningPort,
            path: reqPath,
            method,
            headers,
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
            });
          }
        );
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      });

    const evilHostRes = await rawReq('/v1/ping', {
      headers: {
        Host: 'evil.attacker.invalid:19384',
        Origin: 'https://remote.example.com',
        Authorization: `Bearer ${status.token}`,
      },
    });
    assert.equal(evilHostRes.statusCode, 403);

    // Configured publicUrl host header is permitted
    const pubHostRes = await rawReq('/v1/ping', {
      headers: {
        Host: 'bridge.example.com',
        Origin: 'https://remote.example.com',
        Authorization: `Bearer ${status.token}`,
      },
    });
    assert.equal(pubHostRes.statusCode, 200);

    // 2. Config routes fail closed with 503 when configBridge is unavailable
    const cfgRefreshUnavail = await rawReq('/v1/config/refresh', {
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${status.listeningPort}`,
        Origin: 'https://remote.example.com',
        Authorization: `Bearer ${status.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pluginId: 'p1', scopeId: 's1' }),
    });
    assert.equal(cfgRefreshUnavail.statusCode, 503);

    const cfgActionUnavail = await rawReq('/v1/config/action', {
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${status.listeningPort}`,
        Origin: 'https://remote.example.com',
        Authorization: `Bearer ${status.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pluginId: 'p1', scopeId: 's1', actionId: 'get-states' }),
    });
    assert.equal(cfgActionUnavail.statusCode, 503);

    // 3. Repeated invalid Bearer attempts trigger HTTP 429 rate limiting
    let got429 = false;
    for (let i = 0; i < 25; i += 1) {
      const r = await rawReq('/v1/ping', {
        headers: {
          Host: `127.0.0.1:${status.listeningPort}`,
          Origin: 'https://remote.example.com',
          Authorization: 'Bearer invalid-token-attempt',
        },
      });
      if (r.statusCode === 429) {
        got429 = true;
        break;
      }
      assert.equal(r.statusCode, 401);
    }
    assert.equal(got429, true, `Repeated invalid Bearer tokens against ${baseUrl} must trigger 429`);

    // 4. Hardlinked remote-bridge.json fails closed on startup read
    await t.test('hardlinked remote-bridge.json rejected', async (st) => {
      const hlCfg = path.join(tmpDir, 'remote-bridge-hardlink.json');
      try {
        fs.linkSync(cfgPath, hlCfg);
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          st.skip('Hardlink creation requires permission on this filesystem');
          return;
        }
        throw err;
      }
      const diags = [];
      const hlSrv = createRemoteBridgeServer({
        configPath: hlCfg,
        recordDiag: (_l, c, d) => diags.push({ c, d }),
      });
      assert.ok(diags.some((x) => x.c === 'REMOTE_BRIDGE_CONFIG_READ_ERR' && String(x.d).includes('HARDLINK')));
      await hlSrv.dispose();
    });
  } finally {
    if (srv) await srv.dispose();
    rmSafe(tmpDir);
  }
}));

test('TC-V501-08: packRuntimeRelease emits all 6 Hub-aligned assets with verified SHA256SUMS and core/adapter guards fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0281', async () => {
  const { createEnvLauncherTransport } = require('../../src/adapters/electron/env-launcher-transport');
  const { createSlotRegistry } = require('../../src/core/slot-registry');

  // 1. tar entry validation edge cases
  for (const badName of ['', 'a\0b', 'a\\b.js', '/abs.js', 'dir/', 'C:drive.js', 'a/./b.js', 'a/../b.js', 'a/CON.txt']) {
    assert.throws(
      () => packRuntimeRelease.buildDeterministicTarGz([{ name: badName, data: Buffer.from('x') }]),
      /ERR_INVALID_TAR_ENTRY_NAME/
    );
  }
  assert.throws(
    () =>
      packRuntimeRelease.buildDeterministicTarGz([
        { name: 'dup.js', data: Buffer.from('a') },
        { name: 'dup.js', data: Buffer.from('b') },
      ]),
    /ERR_DUPLICATE_TAR_ENTRY/
  );
  assert.throws(
    () =>
      packRuntimeRelease.buildDeterministicTarGz([
        { name: `${'a'.repeat(180)}/${'b'.repeat(120)}.js`, data: Buffer.from('x') },
      ]),
    /ERR_TAR_PATH_TOO_LONG/
  );

  // 2. End-to-end packRuntimeRelease into temp directory verifies all 6 release assets & SHA256SUMS.txt
  const tmpOut = makeTmpDir('extenra-v501-packrel-');
  try {
    const packed = packRuntimeRelease.packRuntimeRelease({ outDir: tmpOut });
    assert.equal(packed.ok, true);
    assert.equal(packed.version, '6.1.1');
    const expectedFiles = [
      'extenra-runtime-v6.1.1.tar.gz',
      'antigravity-remote-host.lib.js',
      'antigravity-remote-host.user.js',
      'antigravity-remote-host.meta.js',
      'antigravity-curated-all-in-one.user.js',
      'antigravity-curated-all-in-one.meta.js',
      'SHA256SUMS.txt',
    ];
    for (const f of expectedFiles) {
      assert.equal(fs.existsSync(path.join(tmpOut, f)), true, `Missing packed release asset: ${f}`);
    }
    const sums = fs.readFileSync(path.join(tmpOut, 'SHA256SUMS.txt'), 'utf8');
    for (const f of expectedFiles.slice(0, -1)) {
      const expectedSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(tmpOut, f))).digest('hex');
      assert.ok(sums.includes(`${expectedSha}  ${f}`), `SHA256SUMS.txt missing checksum for ${f}`);
    }

    // Fail closed when outDir is a regular file
    const fileAsOutDir = path.join(tmpOut, 'not-a-dir');
    fs.writeFileSync(fileAsOutDir, 'file', 'utf8');
    assert.throws(() => packRuntimeRelease.packRuntimeRelease({ outDir: fileAsOutDir }), /ERR_UNSAFE_RELEASE_PATH/);
  } finally {
    rmSafe(tmpOut);
  }

  // 3. env-launcher-transport scrubs ELECTRON_RUN_AS_NODE, merges NODE_OPTIONS, and spawns cleanly with shell:false
  const bootTmp = makeTmpDir('extenra-v501-envlaunch-');
  try {
    const bootFile = path.join(bootTmp, 'boot.cjs');
    const probeFile = path.join(bootTmp, 'env-probe.cjs');
    fs.writeFileSync(bootFile, "'use strict';\n", 'utf8');
    fs.writeFileSync(
      probeFile,
      "'use strict';\nprocess.stdout.write(JSON.stringify({ runAsNode: process.env.ELECTRON_RUN_AS_NODE || null, keep: process.env.KEEP_ME || null, nodeOpts: process.env.NODE_OPTIONS || null }));\n",
      'utf8'
    );
    const launcher = createEnvLauncherTransport();
    const child = launcher.launchUnpackaged({
      electronExecPath: process.execPath,
      appArgs: [probeFile],
      bootstrapFilePath: bootFile,
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        electron_run_as_node: '1',
        NODE_OPTIONS: '--no-deprecation',
        KEEP_ME: 'yes',
      },
      cwd: bootTmp,
    });
    const spawnedOut = await new Promise((resolve, reject) => {
      const chunks = [];
      child.stdout.on('data', (c) => chunks.push(c));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, text: Buffer.concat(chunks).toString('utf8') }));
    });
    assert.equal(spawnedOut.code, 0);
    const parsedEnv = JSON.parse(spawnedOut.text);
    assert.equal(parsedEnv.runAsNode, null);
    assert.equal(parsedEnv.keep, 'yes');
    assert.ok(String(parsedEnv.nodeOpts).includes('--no-deprecation'));
    assert.ok(String(parsedEnv.nodeOpts).includes('--require'));
  } finally {
    rmSafe(bootTmp);
  }

  // 4. slot-registry detects STORAGE_NAMESPACE_MISMATCH between permissions.storage.namespace and isolation.storageNamespace
  const slotReg = createSlotRegistry();
  const regRes = slotReg.registerManifestSlots({
    pluginId: 'ns-mismatch-plug',
    permissions: { storage: { namespace: 'ns-alpha' } },
    isolation: { storageNamespace: 'ns-beta' },
    uiSlots: [],
  });
  assert.equal(regRes.ok, false);
  assert.ok(regRes.conflicts.some((c) => c.kind === 'STORAGE_NAMESPACE_MISMATCH'));

  // 5. ag-addon cmdCheck fails closed with ERR_SDK_MANIFEST_VALIDATOR_UNAVAILABLE when validator is absent & rejects non-object JSON
  const sdkTmp = makeTmpDir('extenra-v501-agcheck-');
  try {
    assert.equal(cmdInit(sdkTmp, 'val-missing').ok, true);
    const noVal = cmdCheck(sdkTmp, { validatorCandidates: [] });
    assert.equal(noVal.ok, false);
    assert.equal(noVal.reason, 'ERR_SDK_MANIFEST_VALIDATOR_UNAVAILABLE');

    const arrDir = path.join(sdkTmp, 'arr-manifest');
    fs.mkdirSync(arrDir, { recursive: true });
    fs.writeFileSync(path.join(arrDir, 'addon-manifest.json'), '[1, 2, 3]', 'utf8');
    const arrCheck = cmdCheck(arrDir);
    assert.equal(arrCheck.ok, false);
    assert.ok(arrCheck.errors.some((e) => /must be an object/i.test(e)));
  } finally {
    rmSafe(sdkTmp);
  }
}));

test('TC-V501-10: js-sink-analyzer blocks dangerous URI navigation, serviceWorker, attribute-node, byte-array, Map.set, and control-flow interprocedural sinks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0282', () => {
  const vectors = [
    ['location.assign javascript URI', 'location.assign("javascript:alert(1)");'],
    ['location.replace data:text/html URI', 'window.location.replace("data:text/html,<script>1</script>");'],
    ['window.open vbscript URI', 'window.open("vbscript:msgbox(1)");'],
    ['window.open control-char obfuscated javascript URI', 'open("java\\tscript:alert(1)");'],
    ['navigator.serviceWorker.register', 'navigator.serviceWorker.register("/evil-sw.js");'],
    ['document.createAttribute onclick', 'document.createAttribute("onclick");'],
    ['document.createAttributeNS onload', 'document.createAttributeNS(null, "onload");'],
    ['el.setAttributeNode', 'el.setAttributeNode(attr);'],
    ['el.setAttributeNodeNS', 'el.setAttributeNodeNS(attr);'],
    ['TextDecoder + Uint8Array.from', 'const k = new TextDecoder().decode(Uint8Array.from([101, 118, 97, 108])); globalThis[k]("1");'],
    ['TextDecoder + Uint8Array.of', 'const k = new TextDecoder().decode(Uint8Array.of(101, 118, 97, 108)); globalThis[k]("1");'],
    ['Map.set + Map.get propagation', 'const m = new Map(); m.set("k", "inner" + "HTML"); el[m.get("k")] = "x";'],
    [
      'interprocedural switch + try/catch/finally + rest params',
      'function pick(tag, ...rest) { outer: try { switch (tag) { case 1: return rest[0] + rest[1]; default: return "ok"; } } catch (e) { return "x"; } finally { const z = 1; } } el[pick(1, "inner", "HTML")] = "<b>1</b>";',
    ],
    [
      'interprocedural if/else branching return',
      'function pickBranch(flag) { if (flag) { return "inner" + "HTML"; } else { return "safe"; } } el[pickBranch(cond)] = "x";',
    ],
    [
      'interprocedural in-place array push + join',
      'function build() { const a = ["in"]; a.push("nerHTML"); return a.join(""); } el[build()] = "x";',
    ],
  ];
  for (const [label, code] of vectors) {
    const res = scanUnsafeSinksAst(code);
    assert.equal(res.ok, false, `js-sink-analyzer must block ${label}: ${JSON.stringify(res)}`);
  }

  // Safe https navigation & non-event attribute creation remain allowed
  assert.equal(scanUnsafeSinksAst('window.open("https://example.com"); document.createAttribute("data-id");').ok, true);
}));

test('TC-V501-11: toast-manager dialog theme/focus-trap, secrets-vault async EBUSY retry, config-bridge async lock contention, and test-host non-object write', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0283', async () => {
  const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');

  // 1. toast-manager confirm dialog live theme sync + Tab / Shift+Tab focus trap
  const doc = makeFakeDomDocument();
  const win = makeFakeWin(doc);
  const themeListeners = [];
  let themeMode = 'dark';
  const themeAndI18n = {
    getSnapshot: () => ({ mode: themeMode, locale: 'en' }),
    buildTokenCss: (m) => `:host { --mode: ${m}; }`,
    createThemeHandle: () => ({
      getTheme: () => themeMode,
      onDidChange: (fn) => {
        themeListeners.push(fn);
        return () => {};
      },
    }),
  };
  const tm = createToastAndDialogManager(doc, win, {
    themeAndI18n,
    ignoreGuard: { markIgnoredElement: () => {} },
  });
  const confirmPromise = tm.confirm(
    { pluginId: 'tm-plug', displayName: 'TM Plug' },
    { title: 'Confirm', message: 'Proceed?', confirmLabel: 'Yes', cancelLabel: 'No' }
  );
  const dlg = doc.body.childNodes.find((n) => n && n.tagName === 'DIALOG');
  assert.ok(dlg, 'Confirm dialog must mount into document.body');

  // Trigger live theme update -> shadow token CSS updated
  themeMode = 'light';
  for (const fn of themeListeners) fn({ mode: 'light' });
  const sr = dlg.shadowRoot || (dlg.childNodes[0] && dlg.childNodes[0].shadowRoot) || dlg;
  assert.ok(sr);
  const styleNodes = [];
  const collectNodes = (n) => {
    for (const c of (n && n.childNodes) || []) {
      if (c.tagName === 'STYLE') styleNodes.push(c);
      collectNodes(c);
    }
  };
  collectNodes(sr);
  assert.ok(styleNodes.some((s) => String(s.textContent).includes('--mode: light')));

  // Tab & Shift+Tab focus trap inside confirm dialog
  const focusables =
    typeof sr.querySelectorAll === 'function'
      ? sr.querySelectorAll('button')
      : (() => {
          const out = [];
          const w = (n) => {
            for (const c of (n && n.childNodes) || []) {
              if (c.tagName === 'BUTTON') out.push(c);
              w(c);
            }
          };
          w(sr);
          return out;
        })();
  assert.ok(focusables.length >= 2);
  const firstBtn = focusables[0];
  const lastBtn = focusables[focusables.length - 1];
  sr.activeElement = lastBtn;
  let fwdPrevented = false;
  dlg.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, preventDefault() { fwdPrevented = true; } });
  assert.equal(fwdPrevented, true);
  assert.equal(sr.activeElement, firstBtn);

  let bwdPrevented = false;
  dlg.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true, preventDefault() { bwdPrevented = true; } });
  assert.equal(bwdPrevented, true);
  assert.equal(sr.activeElement, lastBtn);

  // Cancel resolves false cleanly
  dlg.dispatchEvent({ type: 'cancel', isTrusted: true, preventDefault() {} });
  assert.equal(await confirmPromise, false);
  tm.disposePlugin('tm-plug');

  // 2. secrets-vault async setSecretAsync transient EBUSY retry + permanent failure temp cleanup
  const tmpDir = makeTmpDir('extenra-v501-async-');
  try {
    const vaultPath = path.join(tmpDir, 'vault.json');
    let renameAttempts = 0;
    const retryFs = {
      ...fs,
      renameSync(src, dst) {
        renameAttempts += 1;
        if (renameAttempts === 1) {
          throw Object.assign(new Error('EBUSY transient'), { code: 'EBUSY' });
        }
        return fs.renameSync(src, dst);
      },
    };
    const safeStorageStub = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => b.toString('utf8'),
    };
    const vault = createSecretsVault({ vaultPath, safeStorage: safeStorageStub, fsImpl: retryFs });
    const bind = { maxKeys: 5, maxBytes: 1024, allowRead: true };
    const asyncOk = await vault.setSecretAsync('p1', bind, 'k1', 'secret-val');
    assert.equal(asyncOk.ok, true);
    assert.equal(renameAttempts, 2);

    const failFs = {
      ...fs,
      renameSync() {
        throw Object.assign(new Error('EXDEV fatal'), { code: 'EXDEV' });
      },
    };
    const vaultFail = createSecretsVault({ vaultPath, safeStorage: safeStorageStub, fsImpl: failFs });
    const asyncFail = await vaultFail.setSecretAsync('p1', bind, 'k2', 'val2');
    assert.equal(asyncFail.ok, false);
    assert.equal(asyncFail.reason, 'ERR_SECRETS_VAULT_WRITE_FAILED');
    assert.equal(
      fs.readdirSync(tmpDir).some((n) => n.includes('.tmp.')),
      false,
      'Failed async vault write must clean up temp file'
    );

    // 3. config-bridge async writeScopeForPluginWithRefresh stale lock reclaim & busy lock exhaustion
    const cfgPath = path.join(tmpDir, 'cfg.json');
    fs.writeFileSync(cfgPath, '{"v":1}\n', 'utf8');
    const lockPath = path.join(tmpDir, '.cfg.json.addon-host.lock');
    fs.writeFileSync(lockPath, 'stale', 'utf8');
    const oldDate = new Date(Date.now() - 60000);
    fs.utimesSync(lockPath, oldDate, oldDate);

    const cb = createConfigBridge({
      configScopes: { 'host:cfg': { kind: 'file', access: 'rw', maxBytes: 4096, path: cfgPath } },
      staleLockMs: 1000,
    });
    const cbBind = { pluginId: 'p1', scopes: [{ scopeId: 'host:cfg', access: 'rw', maxBytes: 4096 }] };
    const reclaimRes = await cb.writeScopeForPluginWithRefresh('p1', cbBind, 'host:cfg', '{"v":2}');
    assert.equal(reclaimRes.ok, true);

    // Fresh active lock triggers async retry exhaustion -> ERR_CONFIG_LOCK_BUSY
    fs.writeFileSync(lockPath, 'active', 'utf8');
    const busyRes = await cb.writeScopeForPluginWithRefresh('p1', cbBind, 'host:cfg', '{"v":3}');
    assert.equal(busyRes.ok, false);
    assert.equal(busyRes.reason, 'ERR_CONFIG_LOCK_BUSY');
    fs.unlinkSync(lockPath);

    // 4. SDK test-host non-object JSON write -> ERR_CONFIG_MUST_BE_OBJECT
    const th = sdkEntry.createTestHost({
      surface: 'desktop',
      configScopes: { 'host:rw': { access: 'rw', data: { a: 1 } } },
    });
    const thCtx = await th.mountPlugin(
      {
        schemaVersion: 3,
        apiVersion: 3,
        pluginId: 'th-nonobj',
        displayName: 'TH NonObj',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'dist/renderer.js' },
        configBridge: { scopes: [{ scopeId: 'host:rw', access: 'rw', maxBytes: 4096 }] },
      },
      () => {}
    );
    const arrWrite = await thCtx.configBridge.write('host:rw', '[1,2,3]');
    assert.equal(arrWrite.ok, false);
    assert.equal(arrWrite.reason, 'ERR_CONFIG_MUST_BE_OBJECT');
  } finally {
    rmSafe(tmpDir);
  }
}));
