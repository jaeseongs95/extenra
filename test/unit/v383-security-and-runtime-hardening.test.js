'use strict';

/**
 * v3.8.3 Remediation Verification Suite.
 *
 * Covers:
 * - Full compatibility/isolation/uiSlots permission-expansion detection
 * - Primordial UTF-8 byte counting immune to TextEncoder tampering
 * - Acorn AST + token-fallback detection of string-key/array destructuring,
 *   .call/.apply/.bind, Reflect.apply, timer destructuring, and .constructor escapes
 * - Ancestor symlink / NTFS junction verification in trust-verifier and remote-bridge-server
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { detectManifestPermissionExpansion } = require('../../src/runtime/main/github-addon-installer');
const { loadTrustPolicyFile } = require('../../src/runtime/main/trust-verifier');
const { readRemoteBridgeConfigFile, writeRemoteBridgeConfigFileAtomic } = require('../../src/runtime/main/remote-bridge-server');
const { estimateUtf8Length, createBrowserIo } = require('../../src/runtime/renderer/browser-io');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

function createTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('TC-V383-01: detectManifestPermissionExpansion catches isolation, compatibility, and uiSlots vectors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0071', () => {
  const base = {
    schemaVersion: 4,
    pluginId: 'plug-a',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    compatibility: {
      hostProfiles: ['antigravity-desktop'],
      excludeHostProfiles: ['other-host'],
      surfaces: ['desktop'],
    },
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    isolation: {
      storageNamespace: 'plug-a-ns',
      ipcChannelPrefix: 'plug-a:',
    },
    uiSlots: [
      { slot: 'status-bar', slotId: 'main', scope: 'addon-owned-slot', anchor: 'status-bar', shadow: true },
    ],
  };

  assert.deepEqual(detectManifestPermissionExpansion(base, JSON.parse(JSON.stringify(base))), {
    expanded: false,
    details: [],
  });

  // Shrinking surfaces (['desktop', 'remote-web'] -> ['desktop']) must NOT trigger expansion
  const unrestrictedSurfaces = JSON.parse(JSON.stringify(base));
  delete unrestrictedSurfaces.compatibility.surfaces;
  const shrunkSurfaces = JSON.parse(JSON.stringify(unrestrictedSurfaces));
  shrunkSurfaces.compatibility.surfaces = ['desktop'];
  assert.deepEqual(detectManifestPermissionExpansion(unrestrictedSurfaces, shrunkSurfaces), {
    expanded: false,
    details: [],
  });

  const vectors = [
    ['isolation.storageNamespace', (m) => { m.isolation.storageNamespace = 'plug-b-ns'; }],
    ['storage.namespace fallback', (m) => { delete m.isolation.storageNamespace; }],
    ['isolation.ipcChannelPrefix', (m) => { m.isolation.ipcChannelPrefix = 'plug-b:'; }],
    ['compatibility.surfaces expand', (m) => { m.compatibility.surfaces = ['desktop', 'remote-web']; }],
    ['compatibility.surfaces remove', (m) => { delete m.compatibility.surfaces; }],
    ['compatibility.excludeHostProfiles remove', (m) => { m.compatibility.excludeHostProfiles = []; }],
    ['compatibility.hostProfiles remove', (m) => { delete m.compatibility.hostProfiles; }],
    ['uiSlots.scope escalate', (m) => { m.uiSlots[0].scope = 'native-host-only'; }],
    ['uiSlots.anchor change', (m) => { m.uiSlots[0].anchor = 'modal-root'; }],
    ['entry.rendererBundle added', (m) => { delete m.entry.rendererBundle; }],
  ];

  for (const [label, mutate] of vectors) {
    if (label === 'entry.rendererBundle added') {
      const noRenderer = JSON.parse(JSON.stringify(base));
      delete noRenderer.entry.rendererBundle;
      const res = detectManifestPermissionExpansion(noRenderer, base);
      assert.equal(res.expanded, true, `Expected expansion for ${label}`);
      continue;
    }
    const next = JSON.parse(JSON.stringify(base));
    mutate(next);
    const res = detectManifestPermissionExpansion(base, next);
    assert.equal(res.expanded, true, `Expected expansion for ${label}`);
    assert.ok(res.details.length > 0, `Expected details for ${label}`);
  }
}));

test('TC-V383-02: estimateUtf8Length & exportText size limits remain immune to TextEncoder poisoning', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0072', async () => {
  const sample = 'Aé한😀'; // 1 + 2 + 3 + 4 = 10 UTF-8 bytes
  assert.equal(estimateUtf8Length(sample), 10);

  const loneHigh = String.fromCharCode(0xd800, 0x0041); // 3 + 1 = 4 bytes
  assert.equal(estimateUtf8Length(loneHigh), 4);

  const origTextEncoder = globalThis.TextEncoder;
  try {
    globalThis.TextEncoder = class FakeEncoder {
      encode() {
        return new Uint8Array([1]);
      }
    };
    assert.equal(estimateUtf8Length(sample), 10);

    // 600,000 4-byte emoji = 1,200,000 JS UTF-16 code units (< 2MiB length), 2,400,000 UTF-8 bytes (> 2MiB limit)
    const oversizedEmoji = '😀'.repeat(600000);
    const bio = createBrowserIo(
      { createElement: () => ({ setAttribute() {}, click() {}, style: {} }), body: { appendChild() {} } },
      { navigator: { userActivation: { isActive: true } }, Blob: class {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} } }
    );
    const res = await bio.exportText({ filename: 'big.txt', content: oversizedEmoji, mimeType: 'text/plain' });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_FILE_TOO_LARGE');
    assert.equal(res.diagnostic && res.diagnostic.code, 'ERR_FILE_TOO_LARGE');
  } finally {
    globalThis.TextEncoder = origTextEncoder;
  }
}));

test('TC-V383-03: unified Acorn AST detects string-key/array destructuring, .call/.apply/.bind, Reflect.apply, timer aliases, and .constructor escapes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0073', () => {
  const badSnippets = [
    'const { "eval": e } = globalThis; e("1+1");',
    'const { "Function": F } = globalThis; F("return 1")();',
    'const { "innerHTML": h } = Element.prototype;',
    'function f({ "eval": e }) { return e("1"); }',
    'const [{ eval: e }] = [globalThis]; e("1");',
    'const [{ innerHTML: h }] = [el];',
    'setTimeout.call(null, "alert(1)", 0);',
    'setTimeout.apply(null, ["alert(1)", 0]);',
    'setTimeout.bind(null, "alert(1)")();',
    'setInterval["call"](null, "alert(1)", 100);',
    'Reflect.apply(setTimeout, null, ["alert(1)", 0]);',
    'Reflect.apply(eval, null, ["1+1"]);',
    'document.createElement.call(document, "script");',
    'document.createElement.apply(document, ["iframe"]);',
    'el.setAttribute.call(el, "onclick", "alert(1)");',
    'const { setTimeout: st } = globalThis; st("alert(1)", 0);',
    'const { createElement: ce } = document; ce("script");',
    'const C = [].map.constructor; C("alert(1)")();',
    'const C2 = obj["constructor"];',
  ];

  for (const code of badSnippets) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, false, `AST must reject: ${code}`);
  }

  const benignSnippets = [
    'const arr = [{ eval: 1, "Function": "label", innerHTML: false }];',
    'class SafeWidget { constructor(x) { this.x = x; } }',
    'setTimeout(() => console.log("ok"), 0);',
    'setTimeout.call(null, () => console.log("ok"), 0);',
    'Reflect.apply(setTimeout, null, [() => console.log("ok"), 0]);',
    'document.createElement.call(document, "div");',
    'el.setAttribute.call(el, "data-safe", "1");',
  ];
  for (const code of benignSnippets) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, true, `AST false positive: ${code}`);
    assert.deepEqual(astRes.violations, [], `AST violations: ${code}`);
    assert.deepEqual(astRes.diagnostics, [], `AST diagnostics: ${code}`);
    assert.equal(astRes.policyVersion, 1);
  }
}));

test('TC-V383-04: loadTrustPolicyFile and remote-bridge config reject symlink / NTFS junction ancestor directories', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0074', () => {
  const root = createTmpDir('extenra-v383-ancestor-');
  try {
    const outsideDir = path.join(root, 'outside-real');
    const outsideSub = path.join(outsideDir, 'sub');
    fs.mkdirSync(outsideSub, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'trust-policy.json'), JSON.stringify({ schemaVersion: 2, approved: { p: 'a'.repeat(64) } }), 'utf8');
    fs.writeFileSync(path.join(outsideSub, 'trust-policy.json'), JSON.stringify({ schemaVersion: 2, approved: { p: 'a'.repeat(64) } }), 'utf8');
    fs.writeFileSync(path.join(outsideDir, 'remote-bridge.json'), JSON.stringify({ schemaVersion: 1, enabled: true, port: 4444 }), 'utf8');

    const linkDir = path.join(root, 'junc-dir');
    fs.symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');

    // Depth-0 ancestor junction/symlink
    const tpDepth0 = loadTrustPolicyFile(path.join(linkDir, 'trust-policy.json'));
    assert.equal(tpDepth0.ok, false);
    assert.equal(tpDepth0.reason, 'ERR_TRUST_POLICY_SYMLINK_OR_NON_FILE');

    // Depth-1 ancestor junction/symlink (nested subdir inside junction)
    const tpDepth1 = loadTrustPolicyFile(path.join(linkDir, 'sub', 'trust-policy.json'));
    assert.equal(tpDepth1.ok, false);
    assert.equal(tpDepth1.reason, 'ERR_TRUST_POLICY_SYMLINK_OR_NON_FILE');

    const rbRead0 = readRemoteBridgeConfigFile(path.join(linkDir, 'remote-bridge.json'));
    assert.equal(rbRead0.ok, false);
    assert.equal(rbRead0.error, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');

    const rbWrite0 = writeRemoteBridgeConfigFileAtomic(path.join(linkDir, 'new-bridge.json'), { schemaVersion: 1, enabled: false });
    assert.equal(rbWrite0.ok, false);
    assert.equal(rbWrite0.reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}));

test('TC-V383-NATIVE-PRIMORDIALS: browser-io resists Navigator/Blob/Element/Node/HTMLElement/Window/ArrayIterator tampering in native mode', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0075', async () => {
  const bioPath = require.resolve('../../src/runtime/renderer/browser-io');
  const origCacheEntry = require.cache[bioPath];
  const origArrIter = Array.prototype[Symbol.iterator];
  const keys = ['Window', 'Navigator', 'UserActivation', 'Document', 'Element', 'Node', 'HTMLElement', 'Blob', 'URL', 'navigator'];
  const savedDescs = Object.create(null);
  for (const k of keys) {
    savedDescs[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }
  const SavedNodeURL = globalThis.URL;

  try {
    let gestureActive = false;
    let uaGetterThrows = false;
    let openThrows = false;
    let openCalls = 0;
    let nativeBlobCalls = 0;
    let nativeSetAttrCalls = 0;
    let nativeClickCalls = 0;
    let nativeAppendCalls = 0;
    let nativeRemoveCalls = 0;
    let revokedUrls = [];
    let tamperedCalls = 0;

    class SynthUserActivation {}
    Object.defineProperty(SynthUserActivation.prototype, 'isActive', {
      configurable: true,
      get() {
        return gestureActive;
      },
    });
    const uaInstance = new SynthUserActivation();

    class SynthNavigator {}
    Object.defineProperty(SynthNavigator.prototype, 'userActivation', {
      configurable: true,
      get() {
        if (uaGetterThrows) throw new Error('UA_BOOM');
        return uaInstance;
      },
    });
    const navInstance = new SynthNavigator();

    class SynthNode {
      constructor() {
        this._parent = null;
      }
      appendChild(child) {
        nativeAppendCalls += 1;
        child._parent = this;
        return child;
      }
      removeChild(child) {
        nativeRemoveCalls += 1;
        child._parent = null;
        return child;
      }
    }
    Object.defineProperty(SynthNode.prototype, 'parentNode', {
      configurable: true,
      get() {
        return this._parent;
      },
    });

    class SynthElement extends SynthNode {
      constructor() {
        super();
        this.attrs = {};
      }
      setAttribute(k, v) {
        nativeSetAttrCalls += 1;
        this.attrs[k] = v;
      }
    }
    class SynthHTMLElement extends SynthElement {
      click() {
        nativeClickCalls += 1;
      }
    }

    const bodyNode = new SynthHTMLElement();
    class SynthDocument {
      createElement() {
        return new SynthHTMLElement();
      }
    }
    Object.defineProperty(SynthDocument.prototype, 'body', {
      configurable: true,
      get() {
        return bodyNode;
      },
    });
    Object.defineProperty(SynthDocument.prototype, 'documentElement', {
      configurable: true,
      get() {
        return bodyNode;
      },
    });

    class SynthWindow {
      open() {
        openCalls += 1;
        if (openThrows) throw new Error('OPEN_BOOM');
        return {};
      }
    }
    Object.defineProperty(SynthWindow.prototype, 'navigator', {
      configurable: true,
      get() {
        return navInstance;
      },
    });

    let lastBlobItems = null;
    class SynthBlob {
      constructor(parts, opts) {
        nativeBlobCalls += 1;
        lastBlobItems = Array.from(parts);
        this.items = lastBlobItems;
        this.type = opts && opts.type;
      }
    }
    class SynthURL extends SavedNodeURL {
      static createObjectURL() {
        return 'blob:native-1';
      }
      static revokeObjectURL(u) {
        revokedUrls.push(u);
      }
    }

    const stubGlobals = {
      Window: SynthWindow,
      Navigator: SynthNavigator,
      UserActivation: SynthUserActivation,
      Document: SynthDocument,
      Element: SynthElement,
      Node: SynthNode,
      HTMLElement: SynthHTMLElement,
      Blob: SynthBlob,
      URL: SynthURL,
      navigator: navInstance,
    };
    for (const k of keys) {
      Object.defineProperty(globalThis, k, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: stubGlobals[k],
      });
    }

    delete require.cache[bioPath];
    const nativeBio = require(bioPath);
    const nativeWin = new SynthWindow();
    const nativeDoc = new SynthDocument();

    // Tamper shared globals AFTER boot
    delete SynthNavigator.prototype.userActivation;
    SynthElement.prototype.setAttribute = () => {
      tamperedCalls += 1;
    };
    SynthHTMLElement.prototype.click = () => {
      tamperedCalls += 1;
    };
    nativeWin.Blob = class {
      constructor() {
        tamperedCalls += 1;
      }
    };

    // hasActiveUserGesture paths in native browser mode
    assert.equal(nativeBio.hasActiveUserGesture(nativeWin), false);
    gestureActive = true;
    assert.equal(nativeBio.hasActiveUserGesture(nativeWin), true);
    assert.equal(nativeBio.hasActiveUserGesture(null), true); // _BOOT_NAVIGATOR fallback
    assert.equal(nativeBio.hasActiveUserGesture({ navigator: navInstance }), true);
    assert.equal(nativeBio.hasActiveUserGesture({ navigator: {} }), false);
    uaGetterThrows = true;
    assert.equal(nativeBio.hasActiveUserGesture(nativeWin), false);
    uaGetterThrows = false;

    const io = nativeBio.createBrowserIo(nativeDoc, nativeWin);
    const openOk = await io.openExternal('https://example.com');
    assert.deepEqual(openOk, { ok: true, reason: null });
    assert.equal(openCalls, 1);

    openThrows = true;
    const openFail = await io.openExternal('https://example.com');
    assert.equal(openFail.ok, false);
    assert.equal(openFail.reason, 'ERR_OPEN_EXTERNAL_FAILED');
    assert.equal(openFail.diagnostic && openFail.diagnostic.code, 'ERR_OPEN_EXTERNAL_FAILED');

    // Poison Array.prototype[Symbol.iterator] strictly across exportText execution
    let expOk;
    Array.prototype[Symbol.iterator] = function () {
      tamperedCalls += 1;
      return { next: () => ({ done: true, value: undefined }) };
    };
    try {
      expOk = await io.exportText({ filename: 'report.txt', content: 'hello', mimeType: 'text/plain' });
    } finally {
      Array.prototype[Symbol.iterator] = origArrIter;
    }
    assert.deepEqual(expOk, { ok: true, filename: 'report.txt', reason: null });
    assert.deepEqual(lastBlobItems, ['hello']);
    assert.equal(nativeBlobCalls, 1);
    assert.equal(nativeSetAttrCalls, 4);
    assert.equal(nativeAppendCalls, 1);
    assert.equal(nativeClickCalls, 1);
    assert.equal(nativeRemoveCalls, 1);
    assert.deepEqual(revokedUrls, []);
    const revokeDeadline = Date.now() + 2500;
    while (revokedUrls.length === 0 && Date.now() < revokeDeadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.deepEqual(revokedUrls, ['blob:native-1']);
    assert.equal(tamperedCalls, 0);
  } finally {
    Array.prototype[Symbol.iterator] = origArrIter;
    for (const k of keys) {
      if (savedDescs[k]) Object.defineProperty(globalThis, k, savedDescs[k]);
      else delete globalThis[k];
    }
    delete require.cache[bioPath];
    if (origCacheEntry) require.cache[bioPath] = origCacheEntry;
  }
}));
