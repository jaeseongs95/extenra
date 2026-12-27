'use strict';

/**
 * Extenra v3.8.4 Hardening Regression Suite.
 * Covers all 10 Hardening findings across:
 * - Main-process FS safety (`fs-safety.js`) & all 8 consumer modules
 * - Renderer World 998 `browser-io.js` primordial hardening + `objUrl` leak guard
 * - Manifest normalization parity & `update.channel` expansion check
 * - SDK static sink scanner (`ag-addon.js`) AST & token-fallback parity
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  writeAtomicUtf8FileSafe,
} = require('../../src/runtime/main/fs-safety');
const { loadTrustPolicyFile, readVerifiedRendererBundle } = require('../../src/runtime/main/trust-verifier');
const {
  readRemoteBridgeConfigFile,
  writeRemoteBridgeConfigFileAtomic,
  resolveRemoteBundleDescriptor,
} = require('../../src/runtime/main/remote-bridge-server');
const {
  readHostCliMetaFile,
  readRemotePreferencesFile,
  readHostPreferencesFile,
  writeRemotePreferencesFileAtomic,
} = require('../../src/runtime/main/host-admin-service');
const { loadTrustedSourcesPolicy, saveTrustedSourcesPolicyAtomic } = require('../../src/runtime/main/trusted-asset-verifier');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { detectManifestPermissionExpansion, writeAtomicUtf8File } = require('../../src/runtime/main/github-addon-installer');
const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
const { createPluginStorageStore } = require('../../src/runtime/main/plugin-storage-store');
const { normalizeManifest } = require('../../src/core/manifest-normalizer');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('TC-V384-FS-01: isUnsafePlatformPath blocks UNC, mixed-slash UNC, device paths, and NUL with zero syscalls', () => {
  let lstatCalls = 0;
  let mkdirCalls = 0;
  const spyFs = {
    lstatSync() {
      lstatCalls += 1;
      return null;
    },
    mkdirSync() {
      mkdirCalls += 1;
    },
  };

  const badPaths = [
    '',
    '   ',
    null,
    'foo\0bar',
    '\\\\127.0.0.1\\share\\policy.json',
    '//127.0.0.1/share/policy.json',
    '\\/127.0.0.1/invalid-share-w16/trust-policy.json',
    '/\\127.0.0.1\\share\\policy.json',
    '  \\/127.0.0.1/share/policy.json  ',
    '\\\\?\\C:\\temp\\a.json',
    '\\\\.\\pipe\\foo',
    '//?/C:/temp/a.json',
    '//./pipe/foo',
    '\\??\\C:\\temp\\a.json',
  ];

  for (const p of badPaths) {
    assert.equal(isUnsafePlatformPath(p), true, `Expected unsafe path: ${String(p)}`);
    assert.equal(hasUnsafeAncestorDirectory(p, { fsImpl: spyFs }), true);
    if (typeof p === 'string') {
      assert.throws(() => lstatSafeNoFollow(p, spyFs), /ERR_UNSAFE_PLATFORM_PATH/);
    }
    const wRes = writeAtomicUtf8FileSafe(p, '{}', { fsImpl: spyFs, errPrefix: 'ERR_TEST' });
    assert.equal(wRes.ok, false);
  }

  assert.equal(lstatCalls, 0, 'No fs.lstatSync syscall must happen for unsafe paths');
  assert.equal(mkdirCalls, 0, 'No fs.mkdirSync syscall must happen for unsafe paths');

  // Normal paths remain allowed
  assert.equal(isUnsafePlatformPath('/tmp/extenra/trust-policy.json'), false);
  assert.equal(isUnsafePlatformPath('C:\\Users\\demo\\trust-policy.json'), false);
  assert.equal(isUnsafePlatformPath('./trust-policy.json'), false);
});

test('TC-V384-FS-02: full ancestor depth (>= 3 nested dirs under junction/symlink) & UNC rejected across all 8 main modules', () => {
  const root = makeTmp('extenra-v384-anc-');
  try {
    const targetReal = path.join(root, 'outside-real');
    const nestedReal = path.join(targetReal, 'a', 'b', 'c');
    fs.mkdirSync(nestedReal, { recursive: true });
    fs.writeFileSync(path.join(nestedReal, 'trust-policy.json'), JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');
    fs.mkdirSync(path.join(nestedReal, 'src'), { recursive: true });
    fs.writeFileSync(path.join(nestedReal, 'src', 'index.js'), 'module.exports = function () {};\n', 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'remote-bridge.json'), JSON.stringify({ schemaVersion: 1, enabled: false }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'host-cli.json'), JSON.stringify({ cliEntryPath: __filename }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'remote-preferences.json'), JSON.stringify({ addons: {} }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'host-preferences.json'), JSON.stringify({ hostLocale: 'en' }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'trusted-sources.json'), JSON.stringify({ schemaVersion: 1 }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'plugin-sources.json'), JSON.stringify({ schemaVersion: 1, plugins: { 'plug-a': { owner: 'o', repo: 'r' } } }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'update-state.json'), JSON.stringify({ schemaVersion: 1, plugins: {} }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'secrets-vault.json'), JSON.stringify({ schemaVersion: 1, plugins: {} }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'plug-a.json'), JSON.stringify({ v: 1 }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'build-manifest.json'), JSON.stringify({ buildSha8: '12345678', files: { 'a.user.js': 'x', 'a.meta.js': 'y' } }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'a.user.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');

    const linkDir = path.join(root, 'junc');
    fs.symlinkSync(targetReal, linkDir, LINK_DIR_TYPE);
    const deepViaLink = path.join(linkDir, 'a', 'b', 'c');

    const uncPath = '\\/127.0.0.1/invalid-share-w16/file.json';

    // 1. trust-verifier (loadTrustPolicyFile + readVerifiedRendererBundle)
    const bundleManifest = {
      schemaVersion: 4,
      pluginId: 'plug-a',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    };
    assert.equal(loadTrustPolicyFile(path.join(deepViaLink, 'trust-policy.json')).ok, false);
    assert.equal(loadTrustPolicyFile(uncPath).ok, false);
    assert.equal(readVerifiedRendererBundle(deepViaLink, bundleManifest, {}).ok, false);
    assert.equal(readVerifiedRendererBundle(uncPath, bundleManifest, {}).ok, false);

    // 2. remote-bridge-server
    assert.equal(readRemoteBridgeConfigFile(path.join(deepViaLink, 'remote-bridge.json')).ok, false);
    assert.equal(readRemoteBridgeConfigFile(uncPath).ok, false);
    assert.equal(writeRemoteBridgeConfigFileAtomic(path.join(deepViaLink, 'rb-new.json'), { schemaVersion: 1 }).ok, false);
    assert.equal(resolveRemoteBundleDescriptor(deepViaLink).ok, false);
    assert.equal(resolveRemoteBundleDescriptor(uncPath).ok, false);

    // 3. host-admin-service
    assert.equal(readHostCliMetaFile(path.join(deepViaLink, 'host-cli.json')).ok, false);
    assert.equal(readHostCliMetaFile(uncPath).ok, false);
    assert.equal(readRemotePreferencesFile(path.join(deepViaLink, 'remote-preferences.json')).ok, false);
    assert.equal(readRemotePreferencesFile(uncPath).ok, false);
    assert.equal(readHostPreferencesFile(path.join(deepViaLink, 'host-preferences.json')).ok, false);
    assert.equal(readHostPreferencesFile(uncPath).ok, false);
    assert.equal(writeRemotePreferencesFileAtomic(path.join(deepViaLink, 'new.json'), { addons: {} }).ok, false);

    // 4. trusted-asset-verifier
    assert.equal(loadTrustedSourcesPolicy(path.join(deepViaLink, 'trusted-sources.json')).ok, false);
    assert.equal(loadTrustedSourcesPolicy(uncPath).ok, false);
    const saveRes = saveTrustedSourcesPolicyAtomic(path.join(deepViaLink, 'ts-new.json'), { schemaVersion: 1 });
    assert.equal(saveRes.ok, false);
    assert.equal(saveRes.reason, 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK');

    // 5. github-addon-installer writeAtomicUtf8File
    assert.throws(() => writeAtomicUtf8File(path.join(deepViaLink, 'm.json'), '{}'), /ERR_MANIFEST_NON_REGULAR_OR_SYMLINK/);

    // 6. update-manager stores (junction & UNC must fail closed, never read 'plug-a')
    const um = createUpdateManager({
      pluginSourcesPath: path.join(deepViaLink, 'plugin-sources.json'),
      updateStatePath: path.join(deepViaLink, 'update-state.json'),
    });
    const psRes = um.getPluginSources();
    assert.equal(psRes.ok, false);
    assert.equal(psRes.reason, 'ERR_STORE_NON_REGULAR_OR_TOO_LARGE');
    assert.deepEqual(psRes.plugins, {});
    assert.equal(Object.keys(um.getCachedState().plugins).length, 0);
    um.dispose();
    const umUnc = createUpdateManager({
      pluginSourcesPath: uncPath,
      updateStatePath: uncPath,
    });
    const psUnc = umUnc.getPluginSources();
    assert.equal(psUnc.ok, false);
    assert.equal(psUnc.reason, 'ERR_STORE_NON_REGULAR_OR_TOO_LARGE');
    assert.deepEqual(psUnc.plugins, {});
    umUnc.dispose();

    // 7. secrets-vault
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => b.toString('utf8'),
    };
    const vaultBinding = { maxKeys: 4, maxBytes: 4096, allowRead: true };
    const vault = createSecretsVault({ vaultPath: path.join(deepViaLink, 'secrets-vault.json'), safeStorage: mockSafeStorage });
    const vHas = vault.hasSecret('plug-a', vaultBinding, 'api_key');
    assert.equal(vHas.ok, false);
    assert.equal(vHas.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    const vSet = vault.setSecret('plug-a', vaultBinding, 'api_key', 'val');
    assert.equal(vSet.ok, false);
    assert.equal(vSet.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    const vaultUnc = createSecretsVault({ vaultPath: uncPath, safeStorage: mockSafeStorage });
    const vUncHas = vaultUnc.hasSecret('plug-a', vaultBinding, 'api_key');
    assert.equal(vUncHas.ok, false);
    assert.equal(vUncHas.reason, 'ERR_SECRETS_VAULT_INVALID_PATH');

    // 8. plugin-storage-store
    const store = createPluginStorageStore({ storageDir: deepViaLink });
    assert.equal(store.readBucket('plug-a').ok, false);
    assert.equal(store.writeBucket('plug-a', JSON.stringify({ k: { v: 1, exp: null } })).ok, false);
    const storeUnc = createPluginStorageStore({ storageDir: uncPath });
    assert.equal(storeUnc.readBucket('plug-a').ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V384-MANIFEST-01: manifest-normalizer preserves isolation.storageNamespace parity and detects update.channel expansion', () => {
  const rawBase = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'plug-a',
    displayName: 'Plug A',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    isolation: { storageNamespace: 'shared-ns' },
    update: { github: 'owner/repo', channel: 'stable' },
  };
  const normalizedSame = normalizeManifest(JSON.parse(JSON.stringify(rawBase)));
  assert.equal(normalizedSame.permissions.storage.namespace, 'shared-ns');
  assert.deepEqual(detectManifestPermissionExpansion(rawBase, normalizedSame), { expanded: false, details: [] });

  const prereleaseUpgrade = normalizeManifest({
    ...JSON.parse(JSON.stringify(rawBase)),
    update: { github: 'owner/repo', channel: 'prerelease' },
  });
  const expRes = detectManifestPermissionExpansion(rawBase, prereleaseUpgrade);
  assert.equal(expRes.expanded, true);
  assert.ok(expRes.details.includes('update.channel:prerelease'));
});

test('TC-V384-SDK-01: unified Acorn AST catches all Hardening obfuscated sinks without false positives', () => {
  const forbiddenPatternInputs = [
    'setTimeout.bind(null)("alert(1)", 0);',
    'document.createElement.bind(document)("script");',
    'el.setAttribute.bind(el)("onclick", "1");',
    'setTimeout`alert(1)`;',
    'document.createElement`script`;',
    'const { setAttribute: sa } = el;',
    'const { setAttributeNS: sans } = el;',
    'Document.prototype.write.call(document, "<b>x</b>");',
    'Document.prototype.writeln.apply(document, ["<b>x</b>"]);',
    'Reflect.get(globalThis, "eval");',
    'Reflect.set(el, "innerHTML", "<img onerror=1>");',
    'setTimeout.apply(null, [...["alert(1)", 0]]);',
    'Reflect.apply(setTimeout, null, [...["alert(1)", 0]]);',
    'Function.prototype.call.call(setTimeout, null, "alert(1)", 0);',
    'setTimeout?.["call"](null, "alert(1)", 0);',
    'const { ["set" + "Timeout"]: st } = globalThis;',
    'const { ["ev" + "al"]: ev } = globalThis;',
    'Reflect.apply(globalThis["setTimeout"], null, ["alert(1)", 0]);',
    'const { a: { b: { c: { d: { e: { f: { g: { h: { i: { eval: e } } } } } } } } } } = globalThis;',
  ];

  for (const code of forbiddenPatternInputs) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, false, `AST must reject: ${code}`);
  }

  const allowedPatternInputs = [
    'setTimeout.bind(null)(() => console.log("ok"), 0);',
    'document.createElement.bind(document)("div");',
    'el.setAttribute.bind(el)("data-id", "123");',
    'Reflect.get(obj, "displayName");',
    'Reflect.apply(Math.max, null, [...[1, 2, 3]]);',
    'const { a: { b: { c: { d: { e: { f: { g: { h: { i: { label: l } } } } } } } } } } = config;',
  ];

  for (const code of allowedPatternInputs) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, true, `AST false positive: ${code}`);
    assert.deepEqual(astRes.violations, [], `AST violations: ${code}`);
    assert.deepEqual(astRes.diagnostics, [], `AST diagnostics: ${code}`);
    assert.equal(astRes.policyVersion, 1);
  }
});

test('TC-V384-IO-01: browser-io resists Object.prototype.get, %ArrayIteratorPrototype%.next, globalThis.navigator redefinition, URL.prototype getters, and export objUrl leak', async () => {
  const bioPath = require.resolve('../../src/runtime/renderer/browser-io');
  const origCacheEntry = require.cache[bioPath];
  const ArrIterProto = Object.getPrototypeOf([].values());
  const origArrIterNext = ArrIterProto.next;
  const origArrIter = Array.prototype[Symbol.iterator];
  const keys = ['Window', 'Navigator', 'Clipboard', 'Document', 'Element', 'Node', 'HTMLElement', 'HTMLInputElement', 'EventTarget', 'Blob', 'File', 'FileList', 'FileReader', 'URL', 'navigator'];
  const saved = Object.create(null);
  for (const k of keys) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  const SavedURL = globalThis.URL;

  try {
    let curNav;
    class W {}
    class N {}
    class C { writeText() { return Promise.resolve(); } }
    class ET { addEventListener() {} }
    class Nd extends ET { appendChild(c) { c._p = this; } removeChild(c) { c._p = null; } }
    Object.defineProperty(Nd.prototype, 'parentNode', { configurable: true, get() { return this._p; } });
    class El extends Nd { setAttribute() {} }
    class HEl extends El { click() {} }
    class HInp extends HEl {}
    Object.defineProperty(HInp.prototype, 'type', { configurable: true, set() {} });
    Object.defineProperty(HInp.prototype, 'accept', { configurable: true, set() {} });
    Object.defineProperty(HInp.prototype, 'files', { configurable: true, get() { return []; } });
    const bNode = new HEl();
    class Doc { createElement() { return new HInp(); } }
    Object.defineProperty(Doc.prototype, 'body', { configurable: true, get() { return bNode; } });
    Object.defineProperty(Doc.prototype, 'documentElement', { configurable: true, get() { return bNode; } });
    class Blb { constructor(parts) { this.parts = [...parts]; } text() { return Promise.resolve(''); } }
    Object.defineProperty(Blb.prototype, 'size', { configurable: true, get() { return 0; } });
    class Fl extends Blb {}
    Object.defineProperty(Fl.prototype, 'name', { configurable: true, get() { return 'a.txt'; } });
    class FList { item() { return null; } }
    class FR extends ET { readAsText() {} }
    Object.defineProperty(FR.prototype, 'result', { configurable: true, get() { return ''; } });
    const revoked = [];
    let throwOnCreateEl = false;
    class U extends SavedURL {
      static createObjectURL() { return 'blob:w16'; }
      static revokeObjectURL(u) { revoked.push(u); }
    }
    const clipInst = new C();
    curNav = new N();
    Object.defineProperty(N.prototype, 'clipboard', { configurable: true, get() { return clipInst; } });

    const setGlobal = (name, desc) => Object.defineProperty(globalThis, name, desc);
    setGlobal('Window', { configurable: true, writable: true, value: W });
    setGlobal('Navigator', { configurable: true, writable: true, value: N });
    setGlobal('Clipboard', { configurable: true, writable: true, value: C });
    setGlobal('Document', { configurable: true, writable: true, value: Doc });
    setGlobal('Element', { configurable: true, writable: true, value: El });
    setGlobal('Node', { configurable: true, writable: true, value: Nd });
    setGlobal('HTMLElement', { configurable: true, writable: true, value: HEl });
    setGlobal('HTMLInputElement', { configurable: true, writable: true, value: HInp });
    setGlobal('EventTarget', { configurable: true, writable: true, value: ET });
    setGlobal('Blob', { configurable: true, writable: true, value: Blb });
    setGlobal('File', { configurable: true, writable: true, value: Fl });
    setGlobal('FileList', { configurable: true, writable: true, value: FList });
    setGlobal('FileReader', { configurable: true, writable: true, value: FR });
    setGlobal('URL', { configurable: true, writable: true, value: U });
    setGlobal('navigator', { configurable: true, get() { return curNav; } });

    const OrigCreate = Doc.prototype.createElement;
    Doc.prototype.createElement = function(t) {
      if (throwOnCreateEl) throw new Error('CREATE_BOOM');
      return OrigCreate.call(this, t);
    };

    delete require.cache[bioPath];
    const { createBrowserIo } = require('../../src/runtime/renderer/browser-io');
    const winInst = new W();
    const docInst = new Doc();
    const io = createBrowserIo(docInst, winInst);

    // Tamper AFTER boot
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      get() {
        return { clipboard: { writeText() { throw new Error('HIJACKED_NAV'); } } };
      },
    });
    let iterNextCalls = 0;
    ArrIterProto.next = function() {
      iterNextCalls += 1;
      return origArrIterNext.call(this);
    };
    Array.prototype[Symbol.iterator] = function() {
      throw new Error('HIJACKED_ITER');
    };
    Object.defineProperty(Object.prototype, 'get', { configurable: true, value() { return undefined; } });
    Object.defineProperty(U.prototype, 'protocol', { configurable: true, get() { return 'https:'; } });
    Object.defineProperty(U.prototype, 'href', { configurable: true, get() { return 'file:///C:/calc.exe'; } });

    // 1. openExternal uses primordial URL getters
    const extBad = await io.openExternal('javascript:alert(1)');

    // 2. writeClipboardText ignores globalThis.navigator redefinition
    const clipOk = await io.writeClipboardText('hello');

    // 3. exportText revokes objUrl even when createElement throws, and never touches ArrayIteratorPrototype.next
    throwOnCreateEl = true;
    const expFail = await io.exportText({ filename: 'a.txt', content: 'hi', mimeType: 'text/plain' });

    // Restore Object/Array prototypes before calling Node assert.deepEqual (which iterates arrays)
    delete Object.prototype.get;
    ArrIterProto.next = origArrIterNext;
    Array.prototype[Symbol.iterator] = origArrIter;

    assert.equal(extBad.ok, false);
    assert.equal(extBad.reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal(extBad.diagnostic && extBad.diagnostic.code, 'ERR_INVALID_EXTERNAL_URL');
    assert.deepEqual(clipOk, { ok: true, reason: null });
    assert.equal(expFail.ok, false);
    assert.equal(expFail.reason, 'ERR_FILE_EXPORT_FAILED');
    assert.equal(expFail.diagnostic && expFail.diagnostic.code, 'ERR_FILE_EXPORT_FAILED');
    assert.deepEqual(revoked, ['blob:w16']);
    assert.equal(iterNextCalls, 0);
  } finally {
    delete Object.prototype.get;
    ArrIterProto.next = origArrIterNext;
    Array.prototype[Symbol.iterator] = origArrIter;
    for (const k of keys) {
      if (saved[k]) Object.defineProperty(globalThis, k, saved[k]);
      else delete globalThis[k];
    }
    if (origCacheEntry) require.cache[bioPath] = origCacheEntry;
    else delete require.cache[bioPath];
  }
});
