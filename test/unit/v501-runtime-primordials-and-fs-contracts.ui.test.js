'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  rmSafe,
} = require('./v501-runtime-primordials-and-fs-contracts.helpers');
veridgerKind('UI');

test('browser-io export/import/openExternal guards, preload-registrar lifecycle boundaries, and manifest-loader hardlink/parse contracts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0093', async () => {
  const { createBrowserIo } = require('../../src/runtime/renderer/browser-io');
  const { createPreloadRegistrar } = require('../../src/runtime/main/preload-registrar');
  const { loadRawManifestsFromDir } = require('../../src/adapters/manifest-loader');

  // 1. browser-io: openExternal, exportText, importText (FileReader, cancel, oversize, unavailable, throwing click/setup)
  const ioNoWin = createBrowserIo(null, {}, { assertActive: () => {} });
  assert.equal((await ioNoWin.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_UNAVAILABLE');
  assert.equal((await ioNoWin.importText()).reason, 'ERR_FILE_IMPORT_UNAVAILABLE');

  const ioThrowOpen = createBrowserIo(
    { createElement() { throw new Error('DOM_SETUP_BOOM'); } },
    {
      open() { throw new Error('OPEN_BOOM'); },
      navigator: { userActivation: { isActive: true } },
    },
    { assertActive: () => {} }
  );
  assert.equal((await ioThrowOpen.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_FAILED');
  assert.equal((await ioThrowOpen.importText()).reason, 'ERR_FILE_IMPORT_FAILED');

  let exportRevoked = null;
  let lastCreatedInput = null;
  const makeMockDoc = (clickMode = 'ok') => ({
    body: { appendChild() {}, removeChild() {} },
    createElement(tag) {
      const listeners = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        style: {},
        files: [],
        parentNode: null,
        setAttribute() {},
        addEventListener(ev, cb) { listeners.set(ev, cb); },
        emit(ev) { const fn = listeners.get(ev); if (fn) fn(); },
      };
      if (clickMode === 'ok') el.click = () => {};
      else if (clickMode === 'throw') el.click = () => { throw new Error('CLICK_BOOM'); };
      if (tag === 'input') lastCreatedInput = el;
      return el;
    },
  });

  const makeMockWin = (opts = {}) => ({
    navigator: { userActivation: { isActive: opts.active !== false } },
    open() {},
    Blob: class FakeBlob { constructor(parts, o) { this.parts = parts; this.o = o; } },
    URL: {
      createObjectURL() {
        if (opts.throwCreateUrl) throw new Error('OBJ_URL_BOOM');
        return 'blob:mock-1';
      },
      revokeObjectURL(u) { exportRevoked = u; },
    },
    FileReader: opts.fileReader,
  });

  const ioNoGesture = createBrowserIo(makeMockDoc(), makeMockWin({ active: false }), { assertActive: () => {} });
  assert.equal((await ioNoGesture.exportText({ filename: 'a.json', content: '{}' })).reason, 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED');

  const ioOk = createBrowserIo(makeMockDoc(), makeMockWin(), { assertActive: () => {} });
  assert.equal((await ioOk.openExternal('https://example.com/ok')).ok, true);
  assert.equal((await ioOk.exportText({ content: 123 })).reason, 'ERR_INVALID_FILE_CONTENT');
  assert.equal((await ioOk.exportText({ content: 'a'.repeat(2 * 1024 * 1024 + 8) })).reason, 'ERR_FILE_TOO_LARGE');
  assert.equal((await ioOk.exportText({ filename: 'con.json', content: '{}' })).ok, false);
  assert.equal((await ioOk.exportText({ filename: 'a.exe', content: '{}' })).ok, false);
  assert.equal((await ioOk.exportText({ filename: 'a.json', content: '{}', mimeType: 'text/html' })).ok, false);
    const expOk = await ioOk.exportText({ filename: 'data.json', content: '{"ok":1}', mimeType: 'application/json' });
    assert.equal(expOk.ok, true);
    assert.equal(exportRevoked, null);

  const ioThrowUrl = createBrowserIo(makeMockDoc(), makeMockWin({ throwCreateUrl: true }), { assertActive: () => {} });
  assert.equal((await ioThrowUrl.exportText({ filename: 'data.json', content: '{}' })).reason, 'ERR_FILE_EXPORT_FAILED');

  // importText: cancel, empty change, oversize, FileReader load & error, missing FileReader, missing/throwing click
  const pCancel = ioOk.importText();
  lastCreatedInput.emit('cancel');
  assert.equal((await pCancel).reason, 'ERR_FILE_IMPORT_CANCELLED');

  const pEmpty = ioOk.importText();
  lastCreatedInput.files = [];
  lastCreatedInput.emit('change');
  assert.equal((await pEmpty).reason, 'ERR_FILE_IMPORT_CANCELLED');

  const pBig = ioOk.importText({ maxBytes: 1024 });
  lastCreatedInput.files = [{ name: 'big.json', size: 2048 }];
  lastCreatedInput.emit('change');
  assert.equal((await pBig).reason, 'ERR_FILE_TOO_LARGE');

  class OkFileReader {
    readAsText() {
      this.result = '{"imported":true}';
      if (this.onload) this.onload();
    }
  }
  const ioReaderOk = createBrowserIo(makeMockDoc(), makeMockWin({ fileReader: OkFileReader }), { assertActive: () => {} });
  const pReadOk = ioReaderOk.importText({ maxBytes: 4096 });
  lastCreatedInput.files = [{ name: 'ok.json', size: 17 }];
  lastCreatedInput.emit('change');
  const readOkRes = await pReadOk;
  assert.equal(readOkRes.ok, true);
  assert.equal(readOkRes.text, '{"imported":true}');

  class ErrFileReader {
    readAsText() {
      if (this.onerror) this.onerror();
    }
  }
  const ioReaderErr = createBrowserIo(makeMockDoc(), makeMockWin({ fileReader: ErrFileReader }), { assertActive: () => {} });
  const pReadErr = ioReaderErr.importText();
  lastCreatedInput.files = [{ name: 'err.json', size: 10 }];
  lastCreatedInput.emit('change');
  assert.equal((await pReadErr).reason, 'ERR_FILE_READ_FAILED');

  const pNoReader = ioOk.importText();
  lastCreatedInput.files = [{ name: 'noreader.json', size: 10 }];
  lastCreatedInput.emit('change');
  assert.equal((await pNoReader).reason, 'ERR_FILE_READ_FAILED');

  const ioNoClick = createBrowserIo(makeMockDoc('missing'), makeMockWin(), { assertActive: () => {} });
  assert.equal((await ioNoClick.importText()).reason, 'ERR_FILE_IMPORT_UNAVAILABLE');

  const ioThrowClick = createBrowserIo(makeMockDoc('throw'), makeMockWin(), { assertActive: () => {} });
  assert.equal((await ioThrowClick.importText()).reason, 'ERR_FILE_IMPORT_FAILED');

  // 2. preload-registrar & manifest-loader FS/lifecycle boundaries
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-manifest-bounds-'));
  try {
    const preloadFile = path.join(tmpDir, 'preload.js');
    fs.writeFileSync(preloadFile, '// preload\n', 'utf8');
    const hlPreload = path.join(tmpDir, 'preload-hl.js');
    fs.writeFileSync(hlPreload, '// hl\n', 'utf8');
    fs.linkSync(hlPreload, path.join(tmpDir, 'preload-hl-peer.js'));

    // Missing / hardlinked preload script rejected
    const rMissing = createPreloadRegistrar({ app: { isReady: () => true }, sessionModule: {}, preloadPath: hlPreload });
    assert.equal(rMissing.registerNow().reason, 'ERR_PRELOAD_SCRIPT_MISSING');
    assert.equal((await createPreloadRegistrar({ app: null, preloadPath: preloadFile }).ensureRegistered()).reason, 'ERR_NO_APP');

    // App not ready -> ERR_APP_NOT_READY, missing registerPreloadScript -> ERR_REGISTER_PRELOAD_API_UNAVAILABLE
    const rNotReady = createPreloadRegistrar({ app: { isReady: () => false }, sessionModule: {}, preloadPath: preloadFile });
    assert.equal(rNotReady.registerNow().reason, 'ERR_APP_NOT_READY');
    const rNoApi = createPreloadRegistrar({ app: { isReady: () => true }, sessionModule: { defaultSession: {} }, preloadPath: preloadFile });
    assert.equal(rNoApi.registerNow().reason, 'ERR_REGISTER_PRELOAD_API_UNAVAILABLE');

    // Throwing registerPreloadScript -> ERR_PRELOAD_REGISTER_FAILED
    const rFail = createPreloadRegistrar({
      app: { isReady: () => true },
      sessionModule: { defaultSession: { registerPreloadScript() { throw new Error('REG_BOOM'); } } },
      preloadPath: preloadFile,
    });
    assert.equal(rFail.registerNow().reason, 'ERR_PRELOAD_REGISTER_FAILED');

    // Deferred app.whenReady() + prependOnceListener + concurrent ensureRegistered + unregister
    let readyFlag = false;
    let resolveReady;
    const readyPromise = new Promise((r) => { resolveReady = r; });
    const readyListeners = [];
    let unregCalls = 0;
    const rDeferred = createPreloadRegistrar({
      app: {
        isReady: () => readyFlag,
        whenReady: () => readyPromise,
        prependOnceListener(_ev, cb) { readyListeners.push(cb); },
      },
      sessionModule: {
        defaultSession: {
          getPreloadScripts: () => [],
          registerPreloadScript: (spec) => spec.id,
          unregisterPreloadScript: () => { unregCalls += 1; },
        },
      },
      preloadPath: preloadFile,
    });
    const p1 = rDeferred.ensureRegistered();
    const p2 = rDeferred.ensureRegistered();
    readyFlag = true;
    for (const cb of readyListeners) cb();
    resolveReady();
    const [res1, res2] = await Promise.all([p1, p2]);
    assert.equal(res1.ok, true);
    assert.equal(res2.alreadyRegistered, true);
    assert.equal(rDeferred.getStatus().registered, true);
    assert.equal(rDeferred.unregister(), true);
    assert.equal(unregCalls, 1);
    assert.equal(rDeferred.unregister(), false);

    // manifest-loader: unsafe path, non-dir, valid JSON, corrupt JSON, hardlinked JSON skipped, non-JSON ignored
    assert.deepEqual(loadRawManifestsFromDir('\\\\unc\\share\\addons'), []);
    assert.deepEqual(loadRawManifestsFromDir(preloadFile), []);
    const mDir = path.join(tmpDir, 'manifests');
    fs.mkdirSync(mDir, { recursive: true });
    fs.writeFileSync(path.join(mDir, 'a-valid.json'), '{"pluginId":"demo.a"}', 'utf8');
    fs.writeFileSync(path.join(mDir, 'b-bad.json'), '{broken', 'utf8');
    const hlManifest = path.join(mDir, 'c-hardlink.json');
    fs.writeFileSync(hlManifest, '{"pluginId":"demo.hl"}', 'utf8');
    fs.linkSync(hlManifest, path.join(tmpDir, 'manifest-hl-peer.json'));
    fs.writeFileSync(path.join(mDir, 'readme.txt'), 'ignored', 'utf8');
    const loaded = loadRawManifestsFromDir(mDir);
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0].manifest.pluginId, 'demo.a');
    assert.equal(loaded[1].manifest, null);
    assert.ok(typeof loaded[1].parseError === 'string' && loaded[1].parseError.length > 0);
  } finally {
    rmSafe(tmpDir);
  }
}));
