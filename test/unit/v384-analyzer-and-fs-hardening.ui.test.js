'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert } = require('./v384-analyzer-and-fs-hardening.helpers');
veridgerKind('UI');

test('TC-V384-IO-01: browser-io resists Object.prototype.get, %ArrayIteratorPrototype%.next, globalThis.navigator redefinition, URL.prototype getters, and export objUrl leak', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0089', async () => {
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
}));
