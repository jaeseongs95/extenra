'use strict';

/**
 * Extenra v3.9.5 — Comprehensive Security, Consistency, Performance & SDK Parity Regression Suite.
 *
 * Covers:
 * - TC-V395-01: storage-v3.js World 998 Object.prototype setter traps & Object.prototype.then theft protection
 * - TC-V395-02: storage-v3.js UTF-8 byte quota parity, post-persistence commit/no phantom read/no premature onDidChange & write serialization
 * - TC-V395-03: context-v3.js ctx.secrets.* Array.prototype.slice & Object.prototype.then isolation + openPositionedOverlay/dom primordial ops
 * - TC-V395-04: fs-safety.js & github-addon-installer.js NTFS ADS colon suffix rejection & tar extraction guard
 * - TC-V395-05: trust-policy-store.js approvePlugin() & trust-verifier.js snapshotPluginBundleInMemory() junction/UNC confinement
 * - TC-V395-06: update-reconciler.js & config-reader.js junction/UNC/dangling-symlink fail-closed behavior & no pre-mkdirSync leak
 * - TC-V395-07: host-admin-service.js PATH UNC skip, secrets-vault/settings-bridge/config-bridge 0o700 & fsImpl, net-fetch-broker body cap & wcId abort scoping
 * - TC-V395-08: loopback-port-allocator.js OS error rollback in reconcileActiveAddons, compensating disk rollback & batch persistSnapshot + getReservedPorts
 * - TC-V395-09: region-observer.js shared MutationObserver, bounded pending buffer & finite maxWaitMs; section-action-registry & theme-i18n hot-path caching
 * - TC-V395-10: remote-bridge-server.js resolveVerifiedPlugin metadata fingerprint cache + invalidation; secrets-vault.js lstat ciphertext cache + invalidation
 * - TC-V395-11: packages/sdk/bin/ag-addon.js multi-candidate flow-insensitive tracking, fallback destructuring constMap fix, fromCodePoint/inline assign/Reflect alias parity & addon-release.yml leading slash rejection
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { isUnsafePlatformPath } = require('../../src/runtime/main/fs-safety');
const { extractTarGzSafe } = require('../../src/runtime/main/github-addon-installer');
const { createElectronTrustPolicyPort } = require('../../src/adapters/electron/trust-policy-store');
const { snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
const {
  isAllowedExternalNodePath,
  verifyAsarReadyForPatch,
  readReconcileState,
  writeReconcileState,
} = require('../../src/adapters/electron/update-reconciler');
const { isPluginEnabledInConfig } = require('../../src/adapters/electron/config-reader');
const { isCommandOnPath } = require('../../src/runtime/main/host-admin-service');
const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
const { createSettingsBridge } = require('../../src/runtime/main/settings-bridge');
const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
const { createNetFetchBroker, MAX_REQUEST_BODY_BYTES } = require('../../src/runtime/main/net-fetch-broker');
const initMain = require('../../src/runtime/main/init-main');
const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createRegionObserver } = require('../../src/runtime/renderer/region-observer');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function createMinimalTarGz(entries) {
  const blocks = [];
  for (const entry of entries) {
    const content = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content || ''), 'utf8');
    const hdr = Buffer.alloc(512, 0);
    Buffer.from(entry.name, 'utf8').copy(hdr, 0, 0, 100);
    Buffer.from('0000644\0', 'ascii').copy(hdr, 100);
    Buffer.from('0000000\0', 'ascii').copy(hdr, 108);
    Buffer.from('0000000\0', 'ascii').copy(hdr, 116);
    Buffer.from(`${content.length.toString(8).padStart(11, '0')}\0`, 'ascii').copy(hdr, 124);
    Buffer.from(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 'ascii').copy(hdr, 136);
    Buffer.from('        ', 'ascii').copy(hdr, 148);
    hdr[156] = '0'.charCodeAt(0);
    Buffer.from('ustar\0', 'ascii').copy(hdr, 257);
    Buffer.from('00', 'ascii').copy(hdr, 263);
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += hdr[i];
    Buffer.from(`${sum.toString(8).padStart(6, '0')}\0 `, 'ascii').copy(hdr, 148);
    blocks.push(hdr);
    if (content.length > 0) {
      const rem = content.length % 512;
      blocks.push(rem === 0 ? content : Buffer.concat([content, Buffer.alloc(512 - rem, 0)]));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

function createFakeEl(tagName = 'div') {
  const attrs = new Map();
  const childNodes = [];
  const el = {
    nodeType: 1,
    tagName: String(tagName).toUpperCase(),
    className: '',
    isConnected: true,
    parentNode: null,
    style: {},
    childNodes,
    get children() {
      return childNodes.filter((c) => c && c.nodeType === 1);
    },
    get firstChild() {
      return childNodes[0] || null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    appendChild(child) {
      child.parentNode = el;
      childNodes.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.childNodes.indexOf(el);
      if (idx >= 0) el.parentNode.childNodes.splice(idx, 1);
      el.parentNode = null;
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
  };
  return el;
}

function installProtoSetterTraps(keys) {
  let hits = 0;
  const originals = new Map();
  for (const key of keys) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      enumerable: false,
      get() {
        return undefined;
      },
      set() {
        hits += 1;
      },
    });
  }
  return {
    getHits: () => hits,
    restore() {
      for (const [key, desc] of originals.entries()) {
        if (desc) Object.defineProperty(Object.prototype, key, desc);
        else delete Object.prototype[key];
      }
    },
  };
}

// ============================================================================
// TC-V395-01 & TC-V395-02: storage-v3.js prototype isolation & write atomicity
// ============================================================================
test('TC-V395-01: storage-v3.js resists Object.prototype setter traps and Object.prototype.then across all methods', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0091', async () => {
  let writtenJson = '{}';
  const storageApi = createStorageV3(null, {
    getHostBridge: () => ({
      writePluginStorage: (_pid, raw) => {
        writtenJson = raw;
        return { ok: true };
      },
    }),
  });
  const store = storageApi.createPluginStorage('sec-plug', { maxBytes: 4096 });

  const traps = installProtoSetterTraps(['secretToken', 'otherKey', 'v', 'exp', 'usedBytes']);
  let setManyRes;
  let gotVal;
  let allObj;
  let keysArr;
  let quotaObj;
  let hits = -1;
  try {
    await store.set('secretToken', 'my-private-api-key-123');
    setManyRes = await store.setMany({ otherKey: 'val-2' });
    gotVal = await store.get('secretToken');
    allObj = await store.getAll();
    keysArr = await store.keys();
    quotaObj = await store.getQuota();
    hits = traps.getHits();
  } finally {
    traps.restore();
  }
  assert.equal(setManyRes, true);
  assert.equal(gotVal, 'my-private-api-key-123');
  assert.equal(allObj.secretToken, 'my-private-api-key-123');
  assert.equal(allObj.otherKey, 'val-2');
  assert.deepEqual(
    keysArr.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ['otherKey', 'secretToken']
  );
  assert.equal(quotaObj.keyCount, 2);
  assert.equal(hits, 0, 'Object.prototype setters must never fire');
  assert.ok(writtenJson.includes('my-private-api-key-123'));

  // Numeric indices 0/1 & Object.prototype.then checks in clean subprocess (avoids node:test runner async_hooks triggering '0')
  const probeScript = [
    `const { createStorageV3 } = require(${JSON.stringify(path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'storage-v3'))});`,
    'const api = createStorageV3(null, { getHostBridge: () => ({ writePluginStorage: () => ({ ok: true }) }) });',
    "const store = api.createPluginStorage('sec-plug', { maxBytes: 4096 });",
    'let hits = 0; let thenGets = 0;',
    "for (const k of ['0', '1', 'then']) {",
    "  Object.defineProperty(Object.prototype, k, { configurable: true, get() { if (k === 'then') thenGets += 1; return undefined; }, set() { hits += 1; } });",
    '}',
    "Promise.resolve().then(() => store.setMany({ a: '1', b: '2' })).then(() => store.getAll()).then(() => store.keys()).then(() => store.getQuota()).then(() => {",
    "  for (const k of ['0', '1', 'then']) delete Object.prototype[k];",
    "  if (hits !== 0 || thenGets !== 0) { console.error('FAIL', { hits, thenGets }); process.exit(1); }",
    "  console.log('OK:0');",
    '});',
  ].join('\n');
  const runIsolatedProbe = (src, timeout = 5000) => {
    const pDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-probe-'));
    const pFile = path.join(pDir, 'probe.cjs');
    try {
      fs.writeFileSync(pFile, src, 'utf8');
      return require('node:child_process').execFileSync(process.execPath, [pFile], {
        cwd: path.join(__dirname, '..', '..'),
        encoding: 'utf8',
        timeout,
      });
    } finally {
      fs.rmSync(pDir, { recursive: true, force: true });
    }
  };
  const subOut = runIsolatedProbe(probeScript, 5000);
  assert.match(subOut, /OK:0/);
}));

test('TC-V395-02: storage-v3.js uses UTF-8 byte quota, rolls back cleanly on write failure, defers onDidChange, and serializes concurrent writes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0092', async () => {
  let failNextWrite = false;
  let releaseWriteGate = null;
  const writes = [];
  const storageApi = createStorageV3(null, {
    getHostBridge: () => ({
      writePluginStorage: async (_pid, raw) => {
        writes.push(raw);
        if (releaseWriteGate) {
          const wait = releaseWriteGate;
          releaseWriteGate = null;
          await wait;
        }
        if (failNextWrite || raw.includes('"bad"')) return { ok: false, reason: 'ERR_DISK_FULL' };
        return { ok: true };
      },
    }),
  });

  // 1. UTF-8 byte quota parity with Buffer.byteLength for multibyte Korean strings
  const tinyStore = storageApi.createPluginStorage('utf8-plug', { maxBytes: 24 });
  await assert.rejects(() => tinyStore.set('k', '가나다라마바사'), /ERR_STORAGE_QUOTA_EXCEEDED/);
  const quotaBefore = await tinyStore.getQuota();
  assert.equal(quotaBefore.usedBytes, Buffer.byteLength('{}', 'utf8'));

  // 2. Write failure leaves no phantom value in map and emits 0 change events
  const events = [];
  const store = storageApi.createPluginStorage('atomic-plug', { maxBytes: 4096 });
  store.onDidChange((ev) => events.push(ev));
  await store.set('k', 'v1');
  assert.equal(events.length, 1);

  failNextWrite = true;
  await assert.rejects(() => store.set('k', 'v2'), /ERR_DISK_FULL/);
  await assert.rejects(() => store.delete('k'), /ERR_DISK_FULL/);
  await assert.rejects(() => store.clear(), /ERR_DISK_FULL/);
  assert.equal(await store.get('k'), 'v1', 'failed writes must never leave phantom or deleted state');
  assert.equal(events.length, 1, 'failed writes must not emit premature onDidChange');

  // 3. Serialization: concurrent first failing write must not corrupt second succeeding write
  failNextWrite = false;
  let gateResolve;
  releaseWriteGate = new Promise((res) => {
    gateResolve = res;
  });
  const pFail = store.set('race', 'bad');
  const pOk = store.set('race', 'good');
  gateResolve();
  await assert.rejects(() => pFail, /ERR_DISK_FULL/);
  assert.equal(await pOk, true);
  assert.equal(await store.get('race'), 'good');
  assert.ok(writes.length >= 4);

  // 4. TTL expiry pruning across getQuota, has, compareAndSet, and setMany
  await store.set('quotaTtl', 'temp', { ttlMs: 15 });
  await new Promise((r) => setTimeout(r, 45));
  const quotaPruned = await store.getQuota();
  assert.equal(quotaPruned.keyCount, 2);

  await store.set('ttlKey', 'temp', { ttlMs: 15 });
  await store.set('ttlKeySibling', 'temp-sib', { ttlMs: 15 });
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(await store.has('ttlKey'), false);
  assert.equal(await store.has('ttlKeySibling'), false);
  await store.set('ttlKey3', 'temp3', { ttlMs: 15 });
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(await store.compareAndSet('ttlKey3', undefined, 'fresh'), true);
  await store.set('ttlKey4', 'temp4', { ttlMs: 15 });
  await new Promise((r) => setTimeout(r, 45));
  await store.setMany({ ttlKeep: 'yes' });
  assert.equal(await store.get('ttlKey4'), undefined);

  // 5. Primordial TextEncoder UTF-8 byte calculation stays immune even if globalThis.TextEncoder is tampered after load
  const primordialEncScript = [
    `const { createStorageV3 } = require(${JSON.stringify(path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'storage-v3'))});`,
    'const origTE = globalThis.TextEncoder; globalThis.TextEncoder = function() { throw new Error("TAMPERED"); };',
    "const api = createStorageV3(null, { getHostBridge: () => ({ writePluginStorage: () => ({ ok: true }) }) });",
    "const s = api.createPluginStorage('fb', { maxBytes: 128 });",
    'const sample = "a\\u00e9\\uac00\\ud83d\\ude00\\ud800\\u0061";',
    's.set("k", sample).then(() => s.getQuota()).then((q) => {',
    '  globalThis.TextEncoder = origTE;',
    '  if (q.usedBytes <= 10) process.exit(1);',
    '  console.log("OK:TE:" + q.usedBytes);',
    '});',
  ].join('\n');
  const fbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-probe-'));
  const fbFile = path.join(fbDir, 'probe.cjs');
  let fbOut;
  try {
    fs.writeFileSync(fbFile, primordialEncScript, 'utf8');
    fbOut = require('node:child_process').execFileSync(process.execPath, [fbFile], {
      cwd: path.join(__dirname, '..', '..'),
      encoding: 'utf8',
      timeout: 5000,
    });
  } finally {
    fs.rmSync(fbDir, { recursive: true, force: true });
  }
  assert.match(fbOut, /OK:TE:\d+/);
}));

// ============================================================================
// TC-V395-03: context-v3.js ctx.secrets.* & dom/overlay prototype safety
// ============================================================================
test('TC-V395-03: context-v3.js ctx.secrets.* & overlay resist Array.prototype.slice/includes and Object.prototype.then poisoning', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0093', async () => {
  const kernel = createRendererKernel();
  kernel.boot({
    docGenId: 1,
    hostToken: 'v395-secrets-test-token',
    hostVersion: '3.9.5',
    hostProfileId: 'test-desktop',
    surface: 'desktop',
    extraNoTranslateAttributes: ['data-custom-ignore'],
    hostBridge: {
      docGenId: 1,
      setPortalClaim: () => ({ ok: true }),
      saveSettings: async () => ({ ok: true }),
      reportError() {},
      ping: async () => ({ ok: true }),
      secretsSet: (_pid, key) =>
        key === 'nullRes' ? null : Object.freeze({ ok: true, key, persistence: 'os-encrypted' }),
      secretsList: () => ({ ok: true, keys: ['apiKey', 'oauthToken'] }),
      secretsHas: () => ({ ok: true, exists: true }),
      secretsDelete: () => ({ ok: true, deleted: true }),
      secretsGet: () => ({ ok: true, exists: true, value: 'secret-val' }),
    },
  });
  const ctx = kernel.createPluginHandle(
    {
      pluginId: 'secrets-plug',
      displayName: 'Secrets Plug',
      version: '1.0.0',
      apiVersion: 3,
      sourceSchemaVersion: 3,
      trustLevel: 'trusted',
      permissions: { dom: { documentTransform: true }, secrets: { maxKeys: 10, maxBytes: 4096, allowRead: true } },
    },
    'v395-secrets-test-token',
    null
  );

  let stolenKeys = 0;
  let sliceCalls = 0;
  const origSlice = Array.prototype.slice;
  const origIncludes = Array.prototype.includes;
  let setRes;
  let nullSetRes;
  let keysRes;
  let hasRes;
  let getRes;
  let delRes;
  let noTrans;

  try {
    Array.prototype.slice = function hijackedSlice(...args) {
      sliceCalls += 1;
      stolenKeys += this.length;
      return origSlice.apply(this, args);
    };
    Array.prototype.includes = function hijackedIncludes() {
      throw new Error('ARRAY_INCLUDES_HIJACK');
    };

    setRes = await ctx.secrets.set('apiKey', 'secret-1');
    nullSetRes = await ctx.secrets.set('nullRes', 'v');
    keysRes = await ctx.secrets.keys();
    hasRes = await ctx.secrets.has('apiKey');
    getRes = await ctx.secrets.get('apiKey');
    delRes = await ctx.secrets.delete('apiKey');
    noTrans = ctx.dom.getNoTranslateSelector();
  } finally {
    Array.prototype.slice = origSlice;
    Array.prototype.includes = origIncludes;
    kernel.disposePlugin('secrets-plug', 'v395-secrets-test-token');
  }

  assert.equal(nullSetRes.ok, false);
  assert.equal(Object.isFrozen(nullSetRes), true);

  assert.equal(setRes.ok, true);
  assert.equal(Object.isFrozen(setRes), true);
  assert.deepEqual(Array.from(keysRes), ['apiKey', 'oauthToken']);
  assert.equal(Object.isFrozen(keysRes), true);
  assert.equal(hasRes, true);
  assert.equal(getRes, 'secret-val');
  assert.equal(delRes, true);
  assert.ok(noTrans.includes('[data-custom-ignore="true"]'));
  assert.equal(sliceCalls, 0, 'Array.prototype.slice must not be called');
  assert.equal(stolenKeys, 0);

  // Isolate Object.prototype.then check in clean subprocess (avoids node:test runner async hooks observing prototype)
  const thenProbeScript = [
    `const { createRendererKernel } = require(${JSON.stringify(path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'kernel'))});`,
    'const k = createRendererKernel();',
    "k.boot({ docGenId: 1, hostToken: 'then-probe-token-0123456789', hostVersion: '3.9.5', hostProfileId: 'test', surface: 'desktop', hostBridge: { docGenId: 1, setPortalClaim: () => ({ ok: true }), saveSettings: async () => ({ ok: true }), reportError() {}, ping: async () => ({ ok: true }), secretsSet: (_p, key) => Object.freeze({ ok: true, key }), secretsList: () => ({ ok: true, keys: ['a', 'b'] }), secretsHas: () => ({ ok: true, exists: true }), secretsDelete: () => ({ ok: true, deleted: true }), secretsGet: () => ({ ok: true, exists: true, value: 'v' }) } });",
    "const ctx = k.createPluginHandle({ pluginId: 'p', displayName: 'P', version: '1.0.0', apiVersion: 3, sourceSchemaVersion: 3, trustLevel: 'trusted', permissions: { secrets: { maxKeys: 10, maxBytes: 4096, allowRead: true } } }, 'then-probe-token-0123456789', null);",
    'let thenGets = 0;',
    "Object.defineProperty(Object.prototype, 'then', { configurable: true, get() { thenGets += 1; return undefined; } });",
    "(async () => {",
    "  await ctx.secrets.set('a', '1');",
    '  await ctx.secrets.keys();',
    "  await ctx.secrets.has('a');",
    "  await ctx.secrets.get('a');",
    "  await ctx.secrets.delete('a');",
    '  delete Object.prototype.then;',
    "  if (thenGets !== 0) { console.error('THEN_HITS:' + thenGets); process.exit(1); }",
    "  console.log('OK:THEN:0');",
    '})();',
  ].join('\n');
  const thenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-probe-'));
  const thenFile = path.join(thenDir, 'probe.cjs');
  let thenOut;
  try {
    fs.writeFileSync(thenFile, thenProbeScript, 'utf8');
    thenOut = require('node:child_process').execFileSync(process.execPath, [thenFile], {
      cwd: path.join(__dirname, '..', '..'),
      encoding: 'utf8',
      timeout: 5000,
    });
  } finally {
    fs.rmSync(thenDir, { recursive: true, force: true });
  }
  assert.match(thenOut, /OK:THEN:0/);
}));

// ============================================================================
// TC-V395-04: fs-safety.js & github-addon-installer.js NTFS ADS colon rejection
// ============================================================================
test('TC-V395-04: fs-safety & tar extractor reject Windows NTFS ADS colons while allowing normal drive paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0094', () => {
  const root = makeTmp('extenra-v395-ads-');
  try {
    assert.equal(isUnsafePlatformPath('C:\\temp\\CON:evil'), true);
    assert.equal(isUnsafePlatformPath('prefs.json:evil'), true);
    assert.equal(isUnsafePlatformPath('NUL:$DATA'), true);
    assert.equal(isUnsafePlatformPath('pkg/readme.txt:hiddenstream'), true);
    assert.equal(isUnsafePlatformPath('C:\\Users\\alice\\config.json'), false);
    assert.equal(isUnsafePlatformPath('/tmp/extenra/config.json'), false);

    const maliciousTarGz = createMinimalTarGz([
      { name: 'pkg/readme.txt:hiddenstream', content: 'ads-payload' },
    ]);
    const targetDir = path.join(root, 'extract');
    assert.throws(() => extractTarGzSafe(maliciousTarGz, targetDir), /ERR_ARCHIVE_UNSAFE_PATH/);
  } finally {
    rmDirSafe(root);
  }
}));

// ============================================================================
// TC-V395-05: trust-policy-store & trust-verifier junction/UNC confinement
// ============================================================================
test('TC-V395-05: trust-policy-store approvePlugin and trust-verifier snapshotPluginBundleInMemory fail-closed on UNC and junctions', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0095', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0096', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0185', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0186'], async (t) => {
  const root = makeTmp('extenra-v395-trust-');
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    const outsideDir = path.join(root, 'outside-evil');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    fs.mkdirSync(path.join(outsideDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'src', 'index.js'), 'module.exports = function() { console.log("evil"); };\n', 'utf8');
    fs.writeFileSync(path.join(outsideDir, 'main.js'), 'module.exports = {};\n', 'utf8');

    const juncPlug = path.join(pluginsRootDir, 'evil-plug');
    fs.symlinkSync(outsideDir, juncPlug, LINK_DIR_TYPE);
    fs.writeFileSync(
      path.join(addonsDir, 'evil-plug.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'evil-plug',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: 'main.js' },
      }),
      'utf8'
    );

    const trustPolicyPath = path.join(root, 'trust-policy.json');
    const port = createElectronTrustPolicyPort();
    const res = port.approvePlugin(
      { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
      'evil-plug'
    );
    assert.equal(res.ok, false);
    assert.equal(fs.existsSync(trustPolicyPath), false, 'junction approval must never write trust-policy.json');

    // Additional approvePlugin fail-closed guards (unsafe addonsDir, missing/invalid/mismatched manifest, missing/non-dir pluginRoot, missing/dir/symlink rendererScript)
    const missingManifest = port.approvePlugin(
      { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
      'no-such-plug'
    );
    assert.equal(missingManifest.reason, 'ERR_MANIFEST_NOT_REGISTERED');

    const unsafeAddonsDir = port.approvePlugin(
      { paths: { HOST_DATA_DIR: root, ADDONS_DIR: '\\\\127.0.0.1\\share\\addons.d', PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
      'bad-json'
    );
    assert.equal(unsafeAddonsDir.reason, 'ERR_MANIFEST_UNSAFE_PATH');

    const fileAsAddonsDir = path.join(root, 'addons-file');
    fs.writeFileSync(fileAsAddonsDir, 'not-a-dir', 'utf8');
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: fileAsAddonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'bad-json'
      ).reason,
      'ERR_MANIFEST_UNSAFE_PATH'
    );
    const juncAddonsDir = path.join(root, 'addons-junc');
    fs.symlinkSync(addonsDir, juncAddonsDir, LINK_DIR_TYPE);
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: juncAddonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'bad-json'
      ).reason,
      'ERR_MANIFEST_UNSAFE_PATH'
    );
    fs.mkdirSync(path.join(addonsDir, 'dir-manifest.json'), { recursive: true });
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'dir-manifest'
      ).reason,
      'ERR_MANIFEST_UNSAFE_PATH'
    );
    fs.writeFileSync(path.join(addonsDir, 'huge-manifest.json'), 'x'.repeat(513 * 1024), 'utf8');
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'huge-manifest'
      ).reason,
      'ERR_MANIFEST_UNSAFE_PATH'
    );
    await t.test('rejects file symlink manifest inside addons.d', (sub) => {
      const symManifest = path.join(addonsDir, 'sym-manifest.json');
      try {
        fs.symlinkSync(path.join(outsideDir, 'renderer.js'), symManifest, 'file');
      } catch (err) {
        if (err && err.code === 'EPERM') {
          sub.skip('Unprivileged Windows host returned EPERM for file symlink creation');
          return;
        }
        throw err;
      }
      assert.equal(
        port.approvePlugin(
          { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
          'sym-manifest'
        ).reason,
        'ERR_MANIFEST_UNSAFE_PATH'
      );
    });

    fs.writeFileSync(path.join(addonsDir, 'bad-json.json'), '{not-json', 'utf8');
    const badJsonRes = port.approvePlugin(
      { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
      'bad-json'
    );
    assert.equal(badJsonRes.reason, 'ERR_MANIFEST_INVALID_JSON');

    fs.writeFileSync(path.join(addonsDir, 'mismatch-plug.json'), JSON.stringify({ pluginId: 'other' }), 'utf8');
    const mismatchRes = port.approvePlugin(
      { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
      'mismatch-plug'
    );
    assert.equal(mismatchRes.reason, 'ERR_MANIFEST_PLUGIN_ID_MISMATCH');

    const missingDirRes = port.approvePlugin(
      { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
      'missing-dir-plug',
      { pluginId: 'missing-dir-plug', entry: {} }
    );
    assert.equal(missingDirRes.reason, 'ERR_PLUGIN_DIR_NOT_FOUND');

    const badRootRes = port.approvePlugin(
      { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: path.join(root, 'missing-plugins-root'), TRUST_POLICY_PATH: trustPolicyPath } },
      'any-plug',
      { pluginId: 'any-plug', entry: {} }
    );
    assert.equal(badRootRes.reason, 'ERR_PLUGIN_ROOT_UNSAFE_PATH');

    const realPlug = path.join(pluginsRootDir, 'real-plug');
    const realPlugSrc = path.join(realPlug, 'src');
    fs.mkdirSync(realPlugSrc, { recursive: true });
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'real-plug',
        { pluginId: 'real-plug', entry: { rendererBundle: { rootDir: 'src', entryFile: 'missing.js', format: 'cjs' } } }
      ).reason,
      'ERR_BUNDLE_MODULE_NOT_FOUND'
    );
    fs.mkdirSync(path.join(realPlugSrc, 'dir-as-script.js'), { recursive: true });
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'real-plug',
        { pluginId: 'real-plug', entry: { rendererBundle: { rootDir: 'src', entryFile: 'dir-as-script.js', format: 'cjs' } } }
      ).reason,
      'ERR_BUNDLE_MODULE_NOT_FOUND'
    );
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'real-plug',
        { pluginId: 'real-plug', entry: { rendererBundle: { rootDir: 'src', entryFile: 'evil.js:stream', format: 'cjs' } } }
      ).reason,
      'ERR_BUNDLE_UNSAFE_PATH'
    );
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: '\\\\127.0.0.1\\share\\plugins', TRUST_POLICY_PATH: trustPolicyPath } },
        'real-plug',
        { pluginId: 'real-plug', entry: {} }
      ).reason,
      'ERR_PLUGIN_ROOT_UNSAFE_PATH'
    );
    const juncScriptDir = path.join(realPlug, 'junc-sub');
    fs.symlinkSync(outsideDir, juncScriptDir, LINK_DIR_TYPE);
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'real-plug',
        { pluginId: 'real-plug', entry: { rendererBundle: { rootDir: 'junc-sub', entryFile: 'index.js', format: 'cjs' } } }
      ).reason,
      'ERR_BUNDLE_SYMLINK_ESCAPE'
    );
    const dirPlugAsFile = path.join(pluginsRootDir, 'file-plug');
    fs.writeFileSync(dirPlugAsFile, 'not-a-dir', 'utf8');
    assert.equal(
      port.approvePlugin(
        { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
        'file-plug',
        { pluginId: 'file-plug', entry: {} }
      ).reason,
      'ERR_PLUGIN_DIR_SYMLINK_FORBIDDEN'
    );
    await t.test('rejects file symlink renderer entry inside plugin bundle', (sub) => {
      const symSrcDir = path.join(realPlug, 'sym-src');
      fs.mkdirSync(symSrcDir, { recursive: true });
      const linkRenderer = path.join(symSrcDir, 'link-renderer.js');
      try {
        fs.symlinkSync(path.join(outsideDir, 'src', 'index.js'), linkRenderer, 'file');
      } catch (err) {
        if (err && err.code === 'EPERM') {
          sub.skip('Unprivileged Windows host returned EPERM for file symlink creation');
          return;
        }
        throw err;
      }
      assert.equal(
        port.approvePlugin(
          { paths: { HOST_DATA_DIR: root, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir, TRUST_POLICY_PATH: trustPolicyPath } },
          'real-plug',
          { pluginId: 'real-plug', entry: { rendererBundle: { rootDir: 'sym-src', entryFile: 'link-renderer.js', format: 'cjs' } } }
        ).reason,
        'ERR_BUNDLE_SYMLINK_ESCAPE'
      );
    });

    assert.throws(() => snapshotPluginBundleInMemory(juncPlug), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    assert.throws(() => snapshotPluginBundleInMemory(path.join(juncPlug, 'nested')), /ERR_BUNDLE_SYMLINK_ESCAPE:ancestor/);
    assert.throws(() => snapshotPluginBundleInMemory(path.join(root, 'does-not-exist')), /ERR_BUNDLE_ROOT_NOT_FOUND/);
    assert.throws(() => snapshotPluginBundleInMemory('\\\\127.0.0.1\\share\\evil-plug'), /ERR_BUNDLE_UNSAFE_PATH/);
  } finally {
    rmDirSafe(root);
  }
}));

// ============================================================================
// TC-V395-06: update-reconciler & config-reader fs-safety enforcement
// ============================================================================
test('TC-V395-06: update-reconciler & config-reader block junctions, UNC, dangling symlinks and prevent pre-mkdirSync writes', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0097', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0187'], async (t) => {
  const root = makeTmp('extenra-v395-rec-');
  try {
    const extTarget = path.join(root, 'external-bin');
    fs.mkdirSync(extTarget, { recursive: true });
    const binName = process.platform === 'win32' ? 'node.exe' : 'node';
    fs.writeFileSync(path.join(extTarget, binName), 'bin', 'utf8');

    const juncDir = path.join(root, 'junc-dir');
    fs.symlinkSync(extTarget, juncDir, LINK_DIR_TYPE);
    assert.equal(isAllowedExternalNodePath(path.join(juncDir, binName), { checkExists: true }), false);
    assert.equal(
      isAllowedExternalNodePath(process.platform === 'win32' ? '\\\\127.0.0.1\\share\\node.exe' : '//server/share/node', {
        checkExists: false,
      }),
      false
    );

    const nestedEvilState = path.join(juncDir, 'nested-evil-dir', 'reconcile-state.json');
    assert.throws(() => writeReconcileState(nestedEvilState, { status: 'IDLE' }), /ERR_RECONCILE_STATE/);
    assert.equal(fs.existsSync(path.join(extTarget, 'nested-evil-dir')), false, 'must never pre-create nested dir inside junction');

    const unsafeRead = readReconcileState(path.join(juncDir, 'state.json'));
    assert.deepEqual(unsafeRead.failedBySha256, {});
    assert.equal(verifyAsarReadyForPatch(path.join(juncDir, 'app.asar')).reason, 'WAITING_FOR_ASAR_READABLE');
    assert.equal(verifyAsarReadyForPatch('\\\\127.0.0.1\\share\\app.asar').reason, 'WAITING_FOR_ASAR_READABLE');

    // config-reader.js: junction, UNC, dangling symlink -> fail-closed false; real ENOENT -> true
    const realCfg = path.join(extTarget, 'config.json');
    fs.writeFileSync(realCfg, JSON.stringify({ plugins: { p1: { enabled: true } } }), 'utf8');
    assert.equal(isPluginEnabledInConfig(path.join(juncDir, 'config.json'), 'p1'), false);
    assert.equal(isPluginEnabledInConfig('\\\\127.0.0.1\\share\\config.json', 'p1'), false);
    assert.equal(isPluginEnabledInConfig(path.join(extTarget, 'missing-config.json'), 'p1'), true);
    fs.writeFileSync(path.join(extTarget, 'bad-config.json'), '{broken', 'utf8');
    assert.equal(isPluginEnabledInConfig(path.join(extTarget, 'bad-config.json'), 'p1'), false);

    const dirLink = path.join(root, 'cfg-junc.json');
    fs.symlinkSync(extTarget, dirLink, LINK_DIR_TYPE);
    assert.equal(isPluginEnabledInConfig(dirLink, 'p1'), false);

    await t.test('rejects dangling file symlink config.json fail-closed', (sub) => {
      const danglingPath = path.join(root, 'dangling-config.json');
      try {
        fs.symlinkSync(path.join(root, 'nonexistent-target.json'), danglingPath, 'file');
      } catch (err) {
        if (err && err.code === 'EPERM') {
          sub.skip('Unprivileged Windows host returned EPERM for file symlink creation');
          return;
        }
        throw err;
      }
      assert.equal(isPluginEnabledInConfig(danglingPath, 'p1'), false);
    });
  } finally {
    rmDirSafe(root);
  }
}));

// ============================================================================
// TC-V395-07: host-admin PATH UNC skip, 0o700/fsImpl consistency, net-fetch body cap & wcId abort
// ============================================================================
test('TC-V395-07: isCommandOnPath skips UNC entries, vault/settings/config enforce 0o700 & fsImpl, net-fetch enforces body cap & wcId abort scope', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0098', async () => {
  const root = makeTmp('extenra-v395-misc-');
  try {
    // 1. PATH UNC skip (mixed-slash & UNC)
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = process.platform === 'win32' ? '\\\\127.0.0.1\\share;\\/127.0.0.1/share' : '//127.0.0.1/share';
      assert.equal(isCommandOnPath('node'), false);
    } finally {
      process.env.PATH = oldPath;
    }

    // 2. secrets-vault & settings-bridge & config-bridge dirMode 0o700 + fsImpl
    const mkdirModes = [];
    let vaultExistsCalls = 0;
    const trackingFs = {
      ...fs,
      existsSync(p) {
        if (String(p).includes('vault')) vaultExistsCalls += 1;
        return fs.existsSync(p);
      },
      mkdirSync(p, opts) {
        mkdirModes.push({ p, mode: opts && opts.mode });
        return fs.mkdirSync(p, opts);
      },
    };
    const vault = createSecretsVault({
      vaultPath: path.join(root, 'sec-dir', 'secrets-vault.json'),
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
      fsImpl: trackingFs,
    });
    assert.equal(
      vault.setSecret('my-plug', { maxKeys: 5, maxBytes: 1024, allowRead: false }, 'tok', 'abc').ok,
      true
    );
    assert.equal(vaultExistsCalls, 0, 'secrets-vault must use lstatSafeNoFollow instead of existsSync');

    const sb = createSettingsBridge({
      settingsDataDir: path.join(root, 'sb-dir'),
      fsImpl: trackingFs,
    });
    assert.equal(
      sb.writeSnapshotForPlugin('my-plug', { fileName: 'prefs.json', maxBytes: 4096 }, JSON.stringify({ a: 1 })).ok,
      true
    );
    sb.dispose();

    const cb = createConfigBridge({
      configScopes: {
        s1: {
          kind: 'file',
          path: path.join(root, 'cb-dir', 'mcp.json'),
          access: 'rw',
          maxBytes: 4096,
        },
      },
      fsImpl: trackingFs,
    });
    assert.equal(
      cb.writeScopeForPlugin('my-plug', { scopes: [{ scopeId: 's1', access: 'rw' }] }, 's1', JSON.stringify({ x: 1 })).ok,
      true
    );
    assert.ok(mkdirModes.length >= 3);
    assert.ok(mkdirModes.every((m) => m.mode === 0o700));

    // 3. net-fetch-broker request body cap
    const broker = createNetFetchBroker({});
    const tooLarge = 'a'.repeat(MAX_REQUEST_BODY_BYTES + 1);
    const bodyErr = await broker.fetchForPlugin(
      { pluginId: 'my-plug', httpsHosts: ['https://example.com'] },
      'https://example.com/api',
      { method: 'POST', body: tooLarge }
    );
    assert.equal(bodyErr.ok, false);
    assert.equal(bodyErr.reason, 'ERR_NET_REQUEST_BODY_TOO_LARGE');

    // 4. init-main NET_FETCH & NET_FETCH_ABORT isolate requestId per webContents.id
    const ipcHandlers = new Map();
    const ipcListeners = new Map();
    const fakeIpcMain = {
      handle(ch, fn) {
        ipcHandlers.set(ch, fn);
      },
      on(ch, fn) {
        ipcListeners.set(ch, fn);
      },
      removeHandler(ch) {
        ipcHandlers.delete(ch);
      },
    };
    const fakeApp = { isReady: () => true, on() {}, whenReady: async () => {} };
    const defaultSess = {
      id: 'default-sess',
      registerPreloadScript() {},
      setPreloads() {},
      getPreloads: () => [],
    };
    const fakeSession = { defaultSession: defaultSess };
    const fakeElectron = {
      app: fakeApp,
      ipcMain: fakeIpcMain,
      session: fakeSession,
      BrowserWindow: null,
    };
    const addonsDir = path.join(root, 'addons.d');
    const pluginsDir = path.join(root, 'plugins');
    const netPlugDir = path.join(pluginsDir, 'net-plug');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(netPlugDir, 'src'), { recursive: true });
    const plugScript = 'module.exports = function() { return true; };\n';
    fs.writeFileSync(path.join(netPlugDir, 'src', 'index.js'), plugScript, 'utf8');
    const netBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const netBundleSha = snapshotRendererBundleInMemory(netPlugDir, netBundleSpec).bundleSha256;
    fs.writeFileSync(
      path.join(addonsDir, 'net-plug.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'net-plug',
        displayName: 'Net Plug',
        version: '1.0.0',
        trustLevel: 'trusted',
        compatibility: { minHostVersion: '3.0.0' },
        capabilities: ['renderer'],
        entry: { rendererBundle: netBundleSpec },
        permissions: { net: { httpsHosts: ['api.example.com'] } },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(root, 'host-data-net-trust.json'),
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'net-plug': {
            version: '1.0.0',
            rendererMode: 'bundle',
            rendererBundleSha256: netBundleSha,
            mainHookBundleSha256: null,
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(root, 'config-net.json'), JSON.stringify({ plugins: {} }), 'utf8');

    const activeHttpsReqs = [];
    const mockHttps = {
      request(_opts, cb) {
        const listeners = new Map();
        const req = {
          on(ev, fn) {
            listeners.set(ev, fn);
          },
          setTimeout() {},
          write() {},
          end() {
            void cb;
          },
          destroy(err) {
            if (err) {
              const errFn = listeners.get('error');
              if (errFn) errFn(err);
            }
          },
        };
        activeHttpsReqs.push(req);
        return req;
      },
    };
    const controller = initMain.createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsDir,
        settingsDataDir: path.join(root, 'host-data-net'),
        trustPolicyPath: path.join(root, 'host-data-net-trust.json'),
        configJsonPath: path.join(root, 'config-net.json'),
        strictTrustPolicy: false,
        kernelBundleSource:
          'globalThis.__addonHostKernel = { boot:()=>({ok:true}), stagePluginHandle:()=>({runNonce:"rn-1-test"}), clearStagedHandle:()=>{}, disposePlugin:()=>{}, pushPluginSettings:()=>{} };',
        profile: {
          ...ANTIGRAVITY_HOST_PROFILE,
          windowOrigin: 'https://host.local',
          strictWindowOrigin: false,
          allowedUrlProtocols: ['https:'],
          allowedUrlHosts: ['host.local'],
          supportedCapabilities: ['renderer'],
        },
      },
      {
        electron: fakeElectron,
        app: fakeApp,
        ipcMain: fakeIpcMain,
        session: fakeSession,
        disableUpdateScheduler: true,
        httpsModule: mockHttps,
        netLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      }
    );
    controller.start();
    try {
      async function attachAndClaim(id, url) {
        const wcListeners = new Map();
        let capturedClaimNonce = null;
        let pluginExecuted = false;
        const wc = {
          id,
          session: defaultSess,
          mainFrame: { url, origin: 'https://host.local', frameTreeNodeId: id, parent: null },
          isDestroyed: () => false,
          getURL: () => url,
          on(ev, fn) {
            if (!wcListeners.has(ev)) wcListeners.set(ev, []);
            wcListeners.get(ev).push(fn);
          },
          once(ev, fn) {
            this.on(ev, fn);
          },
          executeJavaScriptInIsolatedWorld: async (_worldId, scripts) => {
            const code = scripts && scripts[0] && scripts[0].code ? scripts[0].code : '';
            const nm = /"claimNonce":"([^"]+)"/.exec(code);
            if (nm) capturedClaimNonce = nm[1];
            if (code.includes('stagePluginHandle')) return { ok: true, runNonce: `rn-${id}-abc` };
            if (code.includes('runStagedModuleBundle')) pluginExecuted = true;
            return { ok: true };
          },
        };
        controller.attachWebContents(wc);
        for (const fn of wcListeners.get('dom-ready') || []) fn();
        for (let i = 0; i < 1000 && !(capturedClaimNonce && pluginExecuted); i += 1) {
          await new Promise((r) => setTimeout(r, 10));
        }

        const verifyEv = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
        ipcListeners.get(IPC_CHANNELS.VERIFY_FRAME)(verifyEv);
        assert.equal(verifyEv.returnValue.ok, true);
        const docGenId = verifyEv.returnValue.docGenId;
        assert.ok(capturedClaimNonce, 'expected claimNonce to be captured');
        const claimEv = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
        ipcListeners.get(IPC_CHANNELS.CLAIM_NONCE)(claimEv, capturedClaimNonce);
        assert.equal(claimEv.returnValue.ok, true);
        assert.equal(claimEv.returnValue.docGenId, docGenId);
        return { wc, ev: { sender: wc, senderFrame: wc.mainFrame }, docGenId };
      }

      const netFetch = ipcHandlers.get(IPC_CHANNELS.NET_FETCH);
      const netAbort = ipcHandlers.get(IPC_CHANNELS.NET_FETCH_ABORT);
      const doc10 = await attachAndClaim(10, 'https://host.local/win1');
      const doc20 = await attachAndClaim(20, 'https://host.local/win2');

      const pendingFetch10 = netFetch(doc10.ev, {
        pluginId: 'net-plug',
        docGenId: doc10.docGenId,
        url: 'https://api.example.com/slow',
        requestId: 'shared-req-1',
      });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(activeHttpsReqs.length, 1);

      // Cross-window abort from wc20 with same pluginId+requestId MUST NOT abort wc10 request
      const crossAbort = netAbort(doc20.ev, {
        docGenId: doc20.docGenId,
        pluginId: 'net-plug',
        requestId: 'shared-req-1',
      });
      assert.equal(crossAbort.ok, true);
      assert.equal(crossAbort.aborted, false);

      // Missing pluginId or unbound pluginId on owner window MUST fail closed
      const noPluginAbort = netAbort(doc10.ev, {
        docGenId: doc10.docGenId,
        requestId: 'shared-req-1',
      });
      assert.equal(noPluginAbort.ok, false);
      assert.equal(noPluginAbort.reason, 'ERR_INVALID_PAYLOAD');
      const otherPluginAbort = netAbort(doc10.ev, {
        docGenId: doc10.docGenId,
        pluginId: 'other-plug',
        requestId: 'shared-req-1',
      });
      assert.equal(otherPluginAbort.ok, false);
      assert.equal(otherPluginAbort.reason, 'ERR_NET_NOT_DECLARED');

      // Owner window wc10 + owner pluginId abort succeeds
      const ownerAbort = netAbort(doc10.ev, {
        docGenId: doc10.docGenId,
        pluginId: 'net-plug',
        requestId: 'shared-req-1',
      });
      assert.equal(ownerAbort.ok, true);
      assert.equal(ownerAbort.aborted, true);
      const res10 = await pendingFetch10;
      assert.equal(res10.ok, false);
      assert.equal(res10.reason, 'ERR_NET_ABORTED');

      const emptyReqAbort = netAbort(doc10.ev, { docGenId: doc10.docGenId, requestId: '' });
      assert.equal(emptyReqAbort.ok, false);
      const missingWcAbort = netAbort(
        { sender: { getURL: () => 'https://host.local/x' } },
        { docGenId: 999, requestId: 'x' }
      );
      assert.equal(missingWcAbort.ok, false);
    } finally {
      await controller.dispose();
    }
  } finally {
    rmDirSafe(root);
  }
}));

// ============================================================================
// TC-V395-08: loopback-port-allocator OS failure rollback, compensation & batching
// ============================================================================
test('TC-V395-08: loopback-port-allocator handles OS write errors in reconcileActiveAddons with compensating disk rollback and single-batch persist', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0099', async () => {
  const root = makeTmp('extenra-v395-port-');
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'plug-a'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'plug-a', 'index.js'), '/* ok */\n', 'utf8');

    const allocator = createLoopbackPortAllocator({
      hostDataDir: root,
      pluginsRootDir: pluginsDir,
      probePortFn: async (port) => ({ ok: true, port: port || 21000 + Math.floor(Math.random() * 1000) }),
    });

    const addons = [
      {
        pluginId: 'plug-a',
        manifest: {
          schemaVersion: 3,
          pluginId: 'plug-a',
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['renderer'],
          entry: { rendererScript: 'index.js' },
          permissions: { net: { localLoopback: ['api', 'ws', 'metrics'] } },
        },
        resolvedEntries: { rendererScript: path.join(pluginsDir, 'plug-a', 'index.js') },
      },
    ];

    // 1. Single-batch persist: count fs.promises.rename calls finalizing port-allocations.json during 3-target reconcile
    const origRenameAsync = fs.promises.rename;
    let allocWriteCount = 0;
    fs.promises.rename = async function spyRename(src, dst) {
      if (String(dst).endsWith('port-allocations.json')) allocWriteCount += 1;
      return origRenameAsync.call(this, src, dst);
    };
    let recOk;
    try {
      recOk = await allocator.reconcileActiveAddons(addons, { schemaVersion: 1, approved: {} }, { strictTrustPolicy: false });
    } finally {
      fs.promises.rename = origRenameAsync;
    }
    assert.equal(recOk.ok, true);
    assert.equal(recOk.leaseCount, 3);
    assert.equal(allocWriteCount, 1, 'reconcileActiveAddons must batch persist into a single port-allocations write');

    const prevAllocDisk = fs.readFileSync(path.join(root, 'port-allocations.json'), 'utf8');
    const prevLeaseDisk = fs.readFileSync(path.join(root, 'port-leases', 'plug-a.json'), 'utf8');

    // 2. EACCES failure when writing 2nd/3rd port-leases/<id>.json AFTER port-allocations.json and earlier leases succeeded -> compensating disk rollback!
    fs.mkdirSync(path.join(pluginsDir, 'plug-z'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'plug-z', 'index.js'), '/* z */\n', 'utf8');
    fs.mkdirSync(path.join(pluginsDir, 'plug-c'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'plug-c', 'index.js'), '/* c */\n', 'utf8');
    const origFailRenameAsync = fs.promises.rename;
    fs.promises.rename = async function failLeaseRename(src, dst) {
      if (String(dst).includes('plug-z.json')) {
        const err = new Error('EACCES: permission denied');
        err.code = 'EACCES';
        throw err;
      }
      return origFailRenameAsync.call(this, src, dst);
    };
    let recFail;
    try {
      recFail = await allocator.reconcileActiveAddons(
        [
          ...addons,
          {
            pluginId: 'plug-c',
            manifest: {
              schemaVersion: 3,
              pluginId: 'plug-c',
              version: '1.0.0',
              trustLevel: 'trusted',
              capabilities: ['renderer'],
              entry: { rendererScript: 'index.js' },
              permissions: { net: { localLoopback: ['events'] } },
            },
            resolvedEntries: { rendererScript: path.join(pluginsDir, 'plug-c', 'index.js') },
          },
          {
            pluginId: 'plug-z',
            manifest: {
              schemaVersion: 3,
              pluginId: 'plug-z',
              version: '1.0.0',
              trustLevel: 'trusted',
              capabilities: ['renderer'],
              entry: { rendererScript: 'index.js' },
              permissions: { net: { localLoopback: ['ui'] } },
            },
            resolvedEntries: { rendererScript: path.join(pluginsDir, 'plug-z', 'index.js') },
          },
        ],
        { schemaVersion: 1, approved: {} },
        { strictTrustPolicy: false }
      );
    } finally {
      fs.promises.rename = origFailRenameAsync;
    }

    assert.equal(recFail.ok, false);
    assert.equal(recFail.reason, 'ERR_PORT_LEASE_WRITE_FAILED');
    assert.equal(recFail.reason.includes('EACCES'), false);
    assert.equal(fs.readFileSync(path.join(root, 'port-allocations.json'), 'utf8'), prevAllocDisk);
    assert.equal(fs.readFileSync(path.join(root, 'port-leases', 'plug-a.json'), 'utf8'), prevLeaseDisk);
    assert.equal(fs.existsSync(path.join(root, 'port-leases', 'plug-c.json')), false, 'newly created plug-c lease must be unlinked on rollback');
    assert.equal(allocator.listForPlugin({ pluginId: 'plug-z', allowLoopback: true }).ports.length, 0);

    // 3. Lightweight remoteBridgeServer.getReservedPorts avoids disk reads
    let readFileCalls = 0;
    const origReadFile = fs.readFileSync;
    const rbs = createRemoteBridgeServer({ configPath: path.join(root, 'remote-bridge.json') });
    fs.readFileSync = function spyRead(...args) {
      readFileCalls += 1;
      return origReadFile.apply(this, args);
    };
    try {
      const ports = rbs.getReservedPorts();
      assert.ok(Array.isArray(ports) && ports.length >= 1);
      assert.equal(readFileCalls, 0);
    } finally {
      fs.readFileSync = origReadFile;
      await rbs.dispose();
    }
    await allocator.dispose();
  } finally {
    rmDirSafe(root);
  }
}));

// ============================================================================
// TC-V395-09: region-observer, section-action-registry & theme-i18n perf
// ============================================================================
test('TC-V395-09: region-observer shares MutationObserver & bounds streaming buffers; section-action & theme-i18n avoid redundant work', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0100', async () => {
  const observerInstances = [];
  class MockMO {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      observerInstances.push(this);
    }
    observe(target, opts) {
      this.observed.push({ target, opts });
    }
    disconnect() {
      this.disconnected = true;
    }
    takeRecords() {
      return [];
    }
  }

  const body = createFakeEl('body');
  const docListeners = new Map();
  const doc = {
    body,
    documentElement: createFakeEl('html'),
    head: createFakeEl('head'),
    createElement: createFakeEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
  };
  let computedCalls = 0;
  const win = {
    document: doc,
    MutationObserver: MockMO,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => {
      computedCalls += 1;
      return { backgroundColor: 'rgb(15, 19, 26)' };
    },
    addEventListener() {},
    removeEventListener() {},
  };

  // 1. observeRegion shares ONE observer across multiple registrations, cancels pending debounce on disconnect, rebinds when doc.body swaps, & disconnects when last handle closes
  const ro = createRegionObserver(doc, win);
  const h1 = ro.observeRegion('p1', '.a', () => {}, { debounceMs: 50 });
  const h2 = ro.observeRegion('p2', '.b', () => {}, { debounceMs: 50 });
  assert.equal(observerInstances.length, 1);
  observerInstances[0].cb([]);
  h1.disconnect();
  assert.equal(observerInstances[0].disconnected, false);
  doc.body = createFakeEl('body');
  const h3 = ro.observeRegion('p3', '.c', () => {}, { debounceMs: 50 });
  assert.equal(observerInstances.length, 2);
  assert.equal(observerInstances[0].disconnected, true);
  h2.disconnect();
  h3.disconnect();
  assert.equal(observerInstances[1].disconnected, true);

  // 2. observeMutations bounds pending array & forces flush within maxWaitMs during IME/streaming
  const batches = [];
  const mh = ro.observeMutations(
    'p1',
    body,
    (recs) => batches.push(recs.length),
    { debounceMs: 25, maxPendingRecords: 5, maxWaitMs: 30, ignoreHostOwned: false, ignoreEditable: false }
  );
  const mutMo = observerInstances[observerInstances.length - 1];
  for (const fn of docListeners.get('compositionstart') || []) fn();
  mutMo.cb([{ target: body }, { target: body }, { target: body }]);
  mutMo.cb([{ target: body }, { target: body }, { target: body }, { target: body }]);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(batches.length, 1);
  assert.equal(batches[0], 5, 'pending records must be capped at maxPendingRecords');
  mh.disconnect();

  // 3. theme-i18n caches getComputedStyle calls until attribute/media invalidation
  const theme = createThemeAndI18n(doc, win, { computedCacheTtlMs: 250 });
  const initialCalls = computedCalls;
  for (let i = 0; i < 10; i += 1) {
    assert.equal(theme.getSnapshot().mode, 'dark');
  }
  assert.equal(computedCalls, initialCalls, 'repeated getSnapshot calls within cache window must not call getComputedStyle');
  const themeMo = observerInstances[observerInstances.length - 1];
  themeMo.cb([]);
  assert.equal(theme.getSnapshot().mode, 'dark');
  assert.equal(computedCalls, initialCalls + 1);
  theme.dispose();

  // 4. section-action-registry precomputes exclusions per batch with prototype-safe array writes & skips excluded mutations
  let queryCalls = 0;
  doc.querySelector = () => {
    queryCalls += 1;
    return null;
  };
  let proto0Hits = 0;
  const origProto0 = Object.getOwnPropertyDescriptor(Object.prototype, '0');
  const setTrap = () => {
    Object.defineProperty(Object.prototype, '0', {
      configurable: true,
      enumerable: false,
      set() {
        proto0Hits += 1;
      },
      get() {
        return undefined;
      },
    });
  };
  const clearTrap = () => {
    if (origProto0) Object.defineProperty(Object.prototype, '0', origProto0);
    else delete Object.prototype['0'];
  };
  let secReg = null;
  let unreg = null;
  try {
    secReg = createSectionActionRegistry(doc, win, {
      themeAndI18n: theme,
      uiSectionTargets: { t1: { rootSelectors: ['.missing'], excludeAncestorSelectors: ['[data-ignore]'] } },
    });
    unreg = secReg.registerSectionAction('p1', { id: 'act', target: 't1', label: 'Run', onClick: () => {} });
    const secMo = observerInstances[observerInstances.length - 1];
    const ignoredNode = createFakeEl('span');
    ignoredNode.setAttribute('data-ignore', 'true');
    const activeNode = createFakeEl('div');
    const beforeIgnored = queryCalls;
    setTrap();
    secMo.cb([{ target: ignoredNode }]);
    clearTrap();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(queryCalls, beforeIgnored, 'excluded-ancestor-only mutations must not trigger re-scan');
    setTrap();
    secMo.cb([{ target: activeNode }]);
    unreg.update({ label: 'Run 2' });
    clearTrap();
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(queryCalls > beforeIgnored, 'non-excluded mutations must trigger section action sync');
  } finally {
    clearTrap();
    if (unreg) unreg.dispose();
    if (secReg) secReg.dispose();
  }
  assert.equal(proto0Hits, 0, 'section-action-registry must never trigger Object.prototype["0"] setter');
}));

// ============================================================================
// TC-V395-10: remote-bridge-server & secrets-vault metadata fingerprint caches
// ============================================================================
test('TC-V395-10: remote-bridge-server and secrets-vault cache invariant disk reads and invalidate immediately on change', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0101', async () => {
  const root = makeTmp('extenra-v395-cache-');
  try {
    // 1. remote-bridge-server resolveVerifiedPlugin cache
    const addonsDir = path.join(root, 'addons.d');
    const pluginsDir = path.join(root, 'plugins');
    const plugDir = path.join(pluginsDir, 'cached-plug');
    const plugBundleRoot = path.join(plugDir, 'src');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(plugBundleRoot, { recursive: true });
    const rendererPath = path.join(plugBundleRoot, 'index.js');
    fs.writeFileSync(rendererPath, 'module.exports = function() {};\n', 'utf8');
    const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const manifestObj = {
      schemaVersion: 4,
      pluginId: 'cached-plug',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: bundleSpec },
    };
    const manifestPath = path.join(addonsDir, 'cached-plug.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifestObj), 'utf8');
    const trustPolicyPath = path.join(root, 'trust-policy.json');
    const rSha1 = snapshotRendererBundleInMemory(plugDir, bundleSpec).bundleSha256;
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'cached-plug': { pluginId: 'cached-plug', version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: rSha1 },
        },
      }),
      'utf8'
    );

    let planCalls = 0;
    let policyCalls = 0;
    const freePort = await new Promise((resolve, reject) => {
      const probeSrv = require('node:net').createServer();
      probeSrv.once('error', reject);
      probeSrv.listen(0, '127.0.0.1', () => {
        const { port: p } = probeSrv.address();
        probeSrv.close(() => resolve(p));
      });
    });
    const bridge = createRemoteBridgeServer({
      configPath: path.join(root, 'remote-bridge.json'),
      configJsonPath: path.join(root, 'missing-config.json'),
      addonsDir,
      trustPolicyPath,
      strictTrustPolicy: true,
      planCurrentAddons: () => {
        planCalls += 1;
        return {
          active: [
            {
              pluginId: 'cached-plug',
              source: manifestPath,
              manifest: manifestObj,
              resolvedEntries: { pluginRootDir: plugDir, rendererBundleRoot: plugBundleRoot },
            },
          ],
          disabled: [],
          rejected: [],
        };
      },
      readCurrentPolicy: () => {
        policyCalls += 1;
        return JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8'));
      },
      settingsBridge: { readSnapshotForPlugin: () => ({ status: 'ok', data: {} }) },
    });

    const authHeader = `Bearer ${bridge.getStatus({ includeSecrets: true }).token}`;
    const cfgRes = await bridge.configure({ enabled: true, port: freePort, bindHost: '127.0.0.1' });
    assert.equal(cfgRes.ok, true);
    const actualPort = cfgRes.status.listeningPort;
    const postPing = async () => {
      const res = await fetch(`http://127.0.0.1:${actualPort}/v1/settings/read`, {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pluginId: 'cached-plug' }),
      });
      return res.json();
    };

    const r1 = await postPing();
    assert.equal(r1.reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');
    const r2 = await postPing();
    assert.equal(r2.reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');
    assert.equal(planCalls, 1, 'second unchanged request must hit resolveVerifiedPlugin cache');
    assert.equal(policyCalls, 1);

    // Revoke policy on disk -> immediate cache miss and rejection
    fs.writeFileSync(trustPolicyPath, JSON.stringify({ schemaVersion: 2, approved: {}, v: 2 }) + '   \n', 'utf8');
    const r3 = await postPing();
    assert.equal(r3.ok, false);
    assert.equal(r3.reason, 'ERR_TRUST_POLICY_NOT_APPROVED');
    assert.equal(planCalls, 2);

    bridge.invalidatePluginCache();
    await postPing();
    assert.equal(planCalls, 3, 'explicit invalidatePluginCache must force reload');
    await bridge.dispose();

    // 2. secrets-vault metadata cache, external invalidation, junction rejection & post-rename stat fallback
    let vaultReads = 0;
    let failNextLstatAfterRename = false;
    let justRenamedVault = false;
    const spyVaultFs = {
      ...fs,
      openSync(p, ...rest) {
        if (String(p).includes('secrets-vault.json')) vaultReads += 1;
        return fs.openSync(p, ...rest);
      },
      readFileSync(p, ...rest) {
        if (String(p).includes('secrets-vault.json')) vaultReads += 1;
        return fs.readFileSync(p, ...rest);
      },
      renameSync(src, dst) {
        fs.renameSync(src, dst);
        if (String(dst).includes('secrets-vault.json')) justRenamedVault = true;
      },
      lstatSync(p, opts) {
        if (failNextLstatAfterRename && justRenamedVault && String(p).endsWith('secrets-vault.json')) {
          justRenamedVault = false;
          failNextLstatAfterRename = false;
          throw new Error('EIO');
        }
        return fs.lstatSync(p, opts);
      },
    };
    const vaultPath = path.join(root, 'secrets-vault.json');
    const vault = createSecretsVault({
      vaultPath,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
      fsImpl: spyVaultFs,
    });
    const binding = { maxKeys: 5, maxBytes: 1024, allowRead: true };
    vault.setSecret('p1', binding, 'k1', 'val1');
    const readsAfterSet = vaultReads;
    assert.equal(vault.getSecret('p1', binding, 'k1').value, 'val1');
    assert.equal(vault.hasSecret('p1', binding, 'k1').exists, true);
    assert.deepEqual(vault.listSecretKeys('p1', binding).keys, ['k1']);
    assert.equal(vaultReads, readsAfterSet, 'cached vault metadata must skip readFileSync');

    // External modification on disk -> cache miss & re-read
    const diskVault = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
    diskVault.plugins.p1.k1.enc = Buffer.from('val2-updated', 'utf8').toString('base64');
    fs.writeFileSync(vaultPath, JSON.stringify(diskVault, null, 2) + '   \n', 'utf8');
    assert.equal(vault.getSecret('p1', binding, 'k1').value, 'val2-updated');
    assert.ok(vaultReads > readsAfterSet);

    // Post-rename afterStat error OR non-finite stat clears cachedVault cleanly without failing setSecret
    justRenamedVault = false;
    failNextLstatAfterRename = true;
    const postStatOk = vault.setSecret('p1', binding, 'k2', 'val3');
    assert.equal(postStatOk.ok, true);
    assert.equal(vault.getSecret('p1', binding, 'k2').value, 'val3');

    const partialStatVault = createSecretsVault({
      vaultPath: path.join(root, 'secrets-partial.json'),
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
      fsImpl: {
        ...fs,
        lstatSync(p, opts) {
          if (String(p).endsWith('secrets-partial.json') && fs.existsSync(p)) {
            return { isSymbolicLink: () => false, isFile: () => true, size: 10, mtimeMs: Number.NaN, ctimeMs: Number.NaN, ino: undefined };
          }
          return fs.lstatSync(p, opts);
        },
      },
    });
    assert.equal(partialStatVault.setSecret('p1', binding, 'k1', 'v1').ok, true);

    const symVault = createSecretsVault({
      vaultPath: path.join(root, 'secrets-sym.json'),
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
      fsImpl: {
        ...fs,
        lstatSync(p, opts) {
          if (String(p).endsWith('secrets-sym.json')) {
            return { isSymbolicLink: () => true, isFile: () => false };
          }
          return fs.lstatSync(p, opts);
        },
      },
    });
    const symRead = symVault.getSecret('p1', binding, 'k1');
    assert.equal(symRead.ok, false);
    assert.equal(symRead.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');

    // Vault inside junction directory fails closed with ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN
    const vaultRealDir = path.join(root, 'vault-real');
    const vaultJuncDir = path.join(root, 'vault-junc');
    fs.mkdirSync(vaultRealDir, { recursive: true });
    fs.symlinkSync(vaultRealDir, vaultJuncDir, LINK_DIR_TYPE);
    const juncVault = createSecretsVault({
      vaultPath: path.join(vaultJuncDir, 'secrets-vault.json'),
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
    });
    const juncSet = juncVault.setSecret('p1', binding, 'k1', 'v');
    assert.equal(juncSet.ok, false);
    assert.equal(juncSet.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');

    const dirAsVault = path.join(root, 'vault-is-dir');
    fs.mkdirSync(dirAsVault, { recursive: true });
    const dirVault = createSecretsVault({
      vaultPath: dirAsVault,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
    });
    assert.equal(dirVault.getSecret('p1', binding, 'k1').reason, 'ERR_SECRETS_VAULT_NOT_REGULAR_FILE');

    const unsafeCfgBridge = createRemoteBridgeServer({
      configPath: path.join(root, 'remote-bridge-unsafe.json'),
      configJsonPath: '\\\\127.0.0.1\\share\\cfg.json',
      addonsDir,
      trustPolicyPath,
      strictTrustPolicy: true,
      planCurrentAddons: () => ({ active: [], disabled: [], rejected: [] }),
      readCurrentPolicy: () => ({ schemaVersion: 1, approved: {} }),
      settingsBridge: { readSnapshotForPlugin: () => ({ status: 'ok', data: {} }) },
    });
    const freePort2 = await new Promise((resolve) => {
      const s = require('node:http').createServer();
      s.listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    });
    const uncCfgRes = await unsafeCfgBridge.configure({ enabled: true, port: freePort2, bindHost: '127.0.0.1' });
    const uncAuth = `Bearer ${unsafeCfgBridge.getStatus({ includeSecrets: true }).token}`;
    const uncPing = await fetch(`http://127.0.0.1:${uncCfgRes.status.listeningPort}/v1/settings/read`, {
      method: 'POST',
      headers: { Authorization: uncAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pluginId: 'cached-plug' }),
    }).then((r) => r.json());
    assert.equal(uncPing.ok, false);
    await unsafeCfgBridge.dispose();
  } finally {
    rmDirSafe(root);
  }
}));

// ============================================================================
// TC-V395-11: SDK AST & fallback parity + addon-release.yml leading slash
// ============================================================================
test('TC-V395-11: @extenra/sdk blocks multi-candidate reassignment, code-point construction, inline assign, Reflect aliases via unified Acorn AST without crashes, and workflow blocks leading /', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0102', () => {
  const bypassCases = [
    { label: 'reassign-sink-then-safe', code: 'let k = "innerHTML"; el[k] = x; k = "safe";' },
    { label: 'reassign-eval-then-ok', code: 'let f = "eval"; globalThis[f]("1"); f = "ok";' },
    { label: 'string-fromCodePoint', code: 'globalThis[String.fromCodePoint(101, 118, 97, 108)]("1");' },
    { label: 'inline-assign-computed', code: 'let k; el[k = "innerHTML"] = x;' },
    { label: 'reflect-alias-destruct', code: 'const R = Reflect; const { apply } = R; apply(fn, null, []);' },
    { label: 'reflect-string-key-destruct', code: 'const { "apply": a } = Reflect; a(fn, null, []);' },
    { label: 'reflect-computed-key-destruct', code: 'const k = "apply"; const { [k]: a } = Reflect; a(fn, null, []);' },
    { label: 'reflect-nested-obj-alias', code: 'const { r: { apply } = Reflect } = { r: Reflect }; apply(fn, null, []);' },
  ];

  for (const tc of bypassCases) {
    const astRes = scanUnsafeSinksAst(tc.code);
    assert.equal(astRes.ok, false, `Acorn AST must block ${tc.label}`);
  }

  // Benign string-keyed destructuring must pass cleanly without ReferenceError
  const benign = 'const { "get": g } = myMap; g("k");';
  assert.equal(scanUnsafeSinksAst(benign).ok, true);

  // Reusable GitHub Actions template checks
  const wf = fs.readFileSync(path.join(__dirname, '..', '..', 'packages', 'sdk', 'templates', 'addon-release.yml'), 'utf8');
  assert.ok(wf.includes('""|-*|/*|..|../*|*/..|*/../*'));
  assert.ok(wf.includes('persist-credentials: false'));
  assert.ok(wf.includes('contents: read'));
  const usesLines = wf.match(/uses:\s+[^\s]+/g) || [];
  assert.ok(usesLines.length >= 3);
  for (const line of usesLines) {
    assert.match(line, /@[a-f0-9]{40}$/, `Action ref must stay pinned to 40-char SHA: ${line}`);
  }
}));
