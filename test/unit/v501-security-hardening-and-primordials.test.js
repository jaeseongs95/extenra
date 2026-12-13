'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const agAddonCli = require('../../packages/sdk/bin/ag-addon');

const {
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
} = require('../../src/adapters/fs-safety');
const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
} = require('../../src/adapters/fs-lock-atomic');
const { loadRawManifestsFromDir } = require('../../src/adapters/manifest-loader');
const { collectRemoteWebAddons } = require('../../src/adapters/remote-web/addon-collector');
const { createPreloadRegistrar } = require('../../src/runtime/main/preload-registrar');
const {
  readFileScopeSnapshot,
  writeFileScopeSnapshot,
} = require('../../src/runtime/main/config-bridge');
const { readSettingsFileSnapshot } = require('../../src/runtime/main/settings-bridge');
const { parseGitHubRepoUrl } = require('../../src/runtime/main/github-addon-installer');
const { isPendingHostRestartSatisfied, createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');
const asarPatcher = require('../../src/adapters/electron/asar-patcher');
const { createRemoteWebHostLifecyclePort } = require('../../bin/addon-host');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { BOUNDED_READ_FAILURE_KINDS } = require('../../src/core/domain-enums');

const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
const {
  createSchemaUiController,
  createHeaderLocaleSwitch,
} = require('../../src/runtime/renderer/ui-schema-renderer');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');

const ROOT = path.resolve(__dirname, '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_err) {}
}

function scanJs(src) {
  return analyzeEstreeProgram(
    acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true })
  );
}

// ============================================================================
// 1. Static Sink Analyzer — Callback Propagation, Exception Flows, Builtins,
//    Container/Graph Overflow Containment, and Dynamic URI Sinks
// ============================================================================
test('js-sink-analyzer blocks callback propagation, throw/catch, ES2024/2025 builtins, overflow boundaries, and dynamic URI sinks with zero false positives', () => {
  const blockedVectors = [
    ['Array.forEach privileged sink', `['eval'].forEach(k => window[k]('alert(1)'));`],
    ['Array.forEach untyped element sink', `function run(el) { ['innerHTML'].forEach(k => { el[k] = '<b>1</b>'; }); }`],
    ['setTimeout forwarded argument privileged', `setTimeout(k => window[k]('alert(1)'), 0, 'eval');`],
    ['setTimeout forwarded argument untyped', `function run(el) { setTimeout(k => { el[k] = '<b>1</b>'; }, 0, 'innerHTML'); }`],
    ['Reflect.apply user function privileged', `function f(k) { window[k]('alert(1)'); } Reflect.apply(f, null, ['eval']);`],
    ['Reflect.apply user function untyped', `function run(el) { function f(k) { el[k] = '<b>1</b>'; } Reflect.apply(f, null, ['innerHTML']); }`],
    ['Promise.prototype.then.call privileged', `Promise.prototype.then.call(Promise.resolve('eval'), k => window[k]('alert(1)'));`],
    ['Promise.prototype.then.call untyped', `function run(el) { Promise.prototype.then.call(Promise.resolve('innerHTML'), k => { el[k] = '<b>1</b>'; }); }`],
    ['Object setter privileged', `const o = { set x(v) { window[v]('alert(1)'); } }; o.x = 'eval';`],
    ['Object setter untyped', `function run(el) { const o = { set x(v) { el[v] = '<b>1</b>'; } }; o.x = 'innerHTML'; }`],
    ['Class private field privileged', `class C { #k = 'eval'; run() { window[this.#k]('alert(1)'); } } new C().run();`],
    ['Class private field untyped', `function run(el) { class C { #k = 'innerHTML'; go() { el[this.#k] = '<b>1</b>'; } } new C().go(); }`],
    ['Tagged template privileged', `function tag(s) { window[s[0]]('alert(1)'); } tag\`eval\`;`],
    ['Tagged template untyped', `function run(el) { function tag(s) { el[s[0]] = '<b>1</b>'; } tag\`innerHTML\`; }`],
    ['String.replace callback privileged', `'eval'.replace(/eval/, m => { window[m]('alert(1)'); });`],
    ['String.replace callback untyped', `function run(el) { 'innerHTML'.replace(/innerHTML/, m => { el[m] = '<b>1</b>'; }); }`],
    ['JSON.parse reviver privileged', `JSON.parse('{"a":"eval"}', (k, v) => { if (typeof v === 'string') window[v]('alert(1)'); });`],
    ['JSON.parse reviver untyped', `function run(el) { JSON.parse('{"a":"innerHTML"}', (k, v) => { el[v] = '<b>1</b>'; }); }`],
    ['try/throw/catch privileged', `try { throw 'eval'; } catch (k) { window[k]('alert(1)'); }`],
    ['try/throw/catch untyped', `function run(el) { try { throw 'innerHTML'; } catch (k) { el[k] = '<b>1</b>'; } }`],
    ['Promise.try privileged', `Promise.try(() => 'eval').then(k => window[k]('alert(1)'));`],
    ['Promise.try untyped', `function run(el) { Promise.try(() => 'innerHTML').then(k => { el[k] = '<b>1</b>'; }); }`],
    ['Custom thenable await privileged', `async function f() { const k = await { then(r) { r('eval'); } }; window[k]('alert(1)'); }`],
    ['Custom thenable await untyped', `async function f(el) { const k = await { then(r) { r('innerHTML'); } }; el[k] = '<b>1</b>'; }`],
    ['Generator return value privileged', `function* g() { return 'eval'; } const k = g().next().value; window[k]('alert(1)');`],
    ['Generator return value untyped', `function run(el) { function* g() { return 'innerHTML'; } el[g().next().value] = '<b>1</b>'; }`],
    ['Iterator.values().toArray() privileged', `const k = ['eval'].values().toArray()[0]; window[k]('alert(1)');`],
    ['Iterator.from().toArray() untyped', `function run(el) { const k = Iterator.from(['innerHTML']).toArray()[0]; el[k] = '<b>1</b>'; }`],
    ['structuredClone privileged', `const k = structuredClone({ a: 'eval' }).a; window[k]('alert(1)');`],
    ['structuredClone untyped', `function run(el) { const k = structuredClone({ a: 'innerHTML' }).a; el[k] = '<b>1</b>'; }`],
    ['RegExp.exec privileged', `const k = /eval/.exec('eval')[0]; window[k]('alert(1)');`],
    ['String.match untyped', `function run(el) { const k = 'innerHTML'.match(/innerHTML/)[0]; el[k] = '<b>1</b>'; }`],
    ['Int8Array + TextDecoder privileged', `const k = new TextDecoder().decode(new Int8Array([101,118,97,108])); window[k]('alert(1)');`],
    ['Int8Array + TextDecoder untyped', `function run(el) { const k = new TextDecoder().decode(new Int8Array([105,110,110,101,114,72,84,77,76])); el[k] = '<b>1</b>'; }`],
    ['Function.name untyped', `function innerHTML() {} function run(el) { el[innerHTML.name] = '<img src=x>'; }`],
    ['Object.groupBy privileged', `const g = Object.groupBy(['eval'], () => 'k'); window[g.k[0]]('alert(1)');`],
    ['Object.groupBy untyped', `function run(el) { const g = Object.groupBy(['innerHTML'], () => 'k'); el[g.k[0]] = '<b>1</b>'; }`],
    ['Reflect.get(document, location).assign', `Reflect.get(document, 'location').assign('javascript:alert(1)');`],
    ['Reflect.get(navigator, k) via catch', `try { throw 'serviceWorker'; } catch (k) { Reflect.get(navigator, k).register('/sw.js'); }`],
    ['Reflect.get(navigator, dynamicKey)', `function f(k) { Reflect.get(navigator, k).register('/sw.js'); }`],
    ['new URL(javascript:).href', `const a = document.createElement('a'); a.href = new URL('javascript:alert(1)').href;`],
    ['new URL(javascript:) direct assignment', `const a = document.createElement('a'); a.href = new URL('javascript:alert(1)');`],
    ['data:image/svg+xml iframe src', `iframe.src = 'data:image/svg+xml,<svg onload=alert(1)>';`],
    ['data:application/xhtml+xml iframe src', `iframe.src = 'data:application/xhtml+xml,<html/>';`],
    ['anchor protocol javascript:', `const a = document.createElement('a'); a.href = 'foo:alert(1)'; a.protocol = 'javascript:';`],
    ['anchor protocol javascript', `const a = document.createElement('a'); a.protocol = 'javascript';`],
    ['location.href compound += assignment', `location.href = 'java'; location.href += 'script:alert(1)';`],
    ['Array >48 pop privileged', `const a = [${Array(50).fill("'x'").join(',')},'eval']; window[a.pop()]('alert(1)');`],
    ['Array >48 pop untyped', `function run(el) { const a = [${Array(50).fill("'x'").join(',')},'innerHTML']; el[a.pop()] = '<b>1</b>'; }`],
    ['Array >48 at(-1) privileged', `const a = [${Array(50).fill("'x'").join(',')},'eval']; window[a.at(-1)]('alert(1)');`],
    ['Array >48 reverse()[0] privileged', `const a = [${Array(50).fill("'x'").join(',')},'eval']; window[a.reverse()[0]]('alert(1)');`],
    ['Array >48 slice(-1)[0] privileged', `const a = [${Array(50).fill("'x'").join(',')},'eval']; window[a.slice(-1)[0]]('alert(1)');`],
    ['Array push past 48 then pop', `const a = [${Array(50).fill("'x'").join(',')}]; a.push('eval'); window[a.pop()]('alert(1)');`],
    ['Graph node budget overflow fails closed', `const root = { a: {}, b: { target: { inner: 'eval' } } }; ${Array.from({ length: 40 }, (_, i) => `root.a.k${i} = { v: ${i} };`).join('')} root.c = 1; window[root.b.target.inner]('alert(1)');`],
    ['Unmodeled API key on window', `function f() { const k = unknownFutureApi(); window[k]('alert(1)'); }`],
    ['Unmodeled API key on DOM element', `function f() { const el = document.createElement('div'); const k = unknownFutureApi(); el[k] = '<b>x</b>'; }`],
    ['JSON.stringify replacer callback', `function run(el) { JSON.stringify({ a: 'innerHTML' }, (k, v) => { el[v] = '<b>1</b>'; }); }`],
    ['Reflect.construct constructor body', `function run(el) { class C { constructor(k) { el[k] = '<b>1</b>'; } } Reflect.construct(C, ['innerHTML']); }`],
    ['Reflect.construct instance prop', `function run(el) { class C { constructor(k) { this.k = k; } } const c = Reflect.construct(C, ['innerHTML']); el[c.k] = '<b>1</b>'; }`],
    ['Set.prototype.forEach', `function run(el) { const s = new Set(['innerHTML']); s.forEach(k => { el[k] = '<b>1</b>'; }); }`],
    ['Map.prototype.forEach value', `function run(el) { const m = new Map([['a', 'innerHTML']]); m.forEach(v => { el[v] = '<b>1</b>'; }); }`],
    ['Map.prototype.forEach key', `function run(el) { const m = new Map([['innerHTML', 'a']]); m.forEach((v, k) => { el[k] = '<b>1</b>'; }); }`],
    ['URLSearchParams.get', `function run(el) { const k = new URLSearchParams('a=innerHTML').get('a'); el[k] = '<b>1</b>'; }`],
    ['URL.searchParams.get', `function run(el) { const k = new URL('https://x.test/?k=innerHTML').searchParams.get('k'); el[k] = '<b>1</b>'; }`],
    ['super getter property', `function run(el) { class B { get k() { return 'innerHTML'; } } class S extends B { m() { el[super.k] = '<b>1</b>'; } } new S().m(); }`],
    ['Object.getPrototypeOf', `function run(el) { const p = { k: 'innerHTML' }; const o = Object.create(p); el[Object.getPrototypeOf(o).k] = '<b>1</b>'; }`],
    ['Reflect.getPrototypeOf', `function run(el) { const p = { k: 'innerHTML' }; const o = Object.create(p); el[Reflect.getPrototypeOf(o).k] = '<b>1</b>'; }`],
    ['Uint8Array.fromBase64 + TextDecoder', `function run(el) { const k = new TextDecoder().decode(Uint8Array.fromBase64('aW5uZXJIVE1M')); el[k] = '<b>1</b>'; }`],
    ['Uint8Array.subarray + TextDecoder', `function run(el) { const b = new Uint8Array([0,105,110,110,101,114,72,84,77,76]).subarray(1); const k = new TextDecoder().decode(b); el[k] = '<b>1</b>'; }`],
    ['Map.groupBy', `function run(el) { const g = Map.groupBy(['innerHTML'], () => 'k'); el[g.get('k')[0]] = '<b>1</b>'; }`],
    ['Error.message', `function run(el) { el[new Error('innerHTML').message] = '<b>1</b>'; }`],
    ['Symbol.description', `function run(el) { el[Symbol('innerHTML').description] = '<b>1</b>'; }`],
    ['Class.name', `class innerHTML {} function run(el) { el[innerHTML.name] = '<b>1</b>'; }`],
    ['URL.parse(javascript:).href', `const a = document.createElement('a'); a.href = URL.parse('javascript:alert(1)').href;`],
    ['Error() without new message', `const err = Error('innerHTML'); document.body[err.message] = 'x';`],
    ['structuredClone object key', `const cloned = structuredClone({ k: 'innerHTML' }); document.body[cloned.k] = 'x';`],
    ['ClassExpression static prop', `const Cls = class { static k = 'innerHTML'; }; document.body[Cls.k] = 'x';`],
    ['Tagged template call', `const tag = (parts) => parts[0]; const k = tag\`innerHTML\`; document.body[k] = 'x';`],
    ['Bound tagged template call', `const btag = ((p, parts) => p + parts[0]).bind(null, 'inner'); const k = btag\`HTML\`; document.body[k] = 'x';`],
    ['Deep >9 nested object merge overflow', `let deep = { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: { k: 'innerHTML' } } } } } } } } } } }; deep = { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: { k: 'outerHTML' } } } } } } } } } } }; document.body[deep.a.b.c.d.e.f.g.h.i.j.k] = 'x';`],
    ['Wide >64 node object merge overflow', `let wide = {}; wide = { a0:{v:0},a1:{v:1},a2:{v:2},a3:{v:3},a4:{v:4},a5:{v:5},a6:{v:6},a7:{v:7},a8:{v:8},a9:{v:9},b0:{v:0},b1:{v:1},b2:{v:2},b3:{v:3},b4:{v:4},b5:{v:5},b6:{v:6},b7:{v:7},b8:{v:8},b9:{v:9},c0:{v:0},c1:{v:1},c2:{v:2},c3:{v:3},c4:{v:4},c5:{v:5},c6:{v:6},c7:{v:7},c8:{v:8},c9:{v:9},d0:{v:0},d1:{v:1},d2:{v:2},d3:{v:3},d4:{v:4},d5:{v:5},d6:{v:6},d7:{v:7},d8:{v:8},d9:{v:9} }; wide = { ...wide, e0:{v:0},e1:{v:1},e2:{v:2},e3:{v:3},e4:{v:4},e5:{v:5},e6:{v:6},e7:{v:7},e8:{v:8},e9:{v:9},f0:{v:0},f1:{v:1},f2:{v:2},f3:{v:3},f4:{v:4},f5:{v:5},f6:{v:6},f7:{v:7},f8:{v:8},f9:{v:9},g0:{v:0},g1:{v:1},g2:{v:2},g3:{v:3},g4:{v:4},g5:{v:5},g6:{v:6},g7:{v:7} }; document.body[wide.g7] = 'x';`],
    ['Template dynamic javascript prefix', `const u = \`javascript:\${dyn()}\`; location.href = u;`],
    ['Join dynamic javascript prefix', `const u2 = ['javascript:', dyn()].join(''); location.href = u2;`],
    ['Array overflow index >=48 nested property mutation', `const a = []; a[60] = {}; a[60].k = 'innerHTML'; document.body[a[60].k] = 'x';`],
    ['Statement budget >128 overflow fails closed', `function big() { let x = 0; ${Array.from({ length: 132 }, (_, i) => `x = ${i};`).join(' ')} return 'safe'; } document.body[big()] = 'x';`],
    ['Active call chain >=6 overflow fails closed', `function f7() { return 'innerHTML'; } function f6() { return f7(); } function f5() { return f6(); } function f4() { return f5(); } function f3() { return f4(); } function f2() { return f3(); } function f1() { return f2(); } document.body[f1()] = 'x';`],
    ['Generator expression for-loop init yield', `function* g() { let i; for (i = yield 'innerHTML'; false; i++) {} } document.body[[...g()][0]] = 'x';`],
    ['Switch, labeled, try/finally, and async throw return paths', `async function f(c) { lbl: { try { switch (c) { case 1: throw 'innerHTML'; default: break lbl; } } finally { const z = 1; } } } f(1).catch((k) => { document.body[k] = 'x'; });`],
    ['Array toSpliced and with transforms', `const a = ['safe', 'x'].with(1, 'innerHTML').toSpliced(0, 1); document.body[a[0]] = 'x';`],
    ['Function body += compound assignment', `function f() { let k = 'inner'; k += 'HTML'; return k; } document.body[f()] = 'x';`],
    ['Object.defineProperties descriptor getter sink', `const o = {}; Object.defineProperties(o, { k: { get() { return 'innerHTML'; } } }); document.body[o.k] = 'x';`],
  ];

  for (const [label, code] of blockedVectors) {
    const res = scanJs(code);
    assert.equal(res.ok, false, `Must block [${label}]`);
    assert.ok(res.violations.length >= 1, `Must emit violation for [${label}]`);
  }

  const benignVectors = [
    ['benign DOM text and style', `const el = document.createElement('div'); el.textContent = 'hi'; el.style.color = 'red'; el.dataset.id = '1';`],
    ['benign dictionary lookup', `const map = { a: 1, b: 2 }; function get(k) { return map[k]; }`],
    ['benign large array pop', `const arr = [${Array(60).fill("'safe'").join(',')}]; const x = arr.pop(); console.log(x);`],
    ['benign https URL', `const a = document.createElement('a'); a.href = new URL('https://example.com').href; a.protocol = 'https:';`],
  ];
  for (const [label, code] of benignVectors) {
    const res = scanJs(code);
    assert.equal(res.ok, true, `False positive on [${label}]: ${JSON.stringify(res.violations)}`);
    assert.deepEqual(res.violations, []);
  }
});

// ============================================================================
// 2. Shared-Realm (World 998) Live VM Primordial Immunity on Built Kernel Bundle
// ============================================================================
test('rebuilt dist/runtime/renderer/kernel-bundle.cjs resists post-boot prototype and global tampering across all shared-realm modules', async () => {
  const bundleCode = fs.readFileSync(path.join(ROOT, 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs'), 'utf8');

  const outerHostBridge = {
    docGenId: 1,
    profileId: 'test-profile',
    saveSettings: async () => ({ ok: true }),
    ping: async () => ({ ok: true }),
    getHostAdminState: async () => ({
      ok: true,
      host: { version: '5.0.1', buildSha8: 'abcd1234' },
      summary: { totalCount: 1, desktopActiveCount: 1, remoteEligibleCount: 0, remoteEnabledCount: 0 },
      addons: [],
    }),
    getUpdateStatus: async () => ({ ok: true, host: Object.freeze({ currentVersion: '5.0.1', updateAvailable: false }) }),
    getPluginUpdateStatus: async () => ({ ok: true, host: Object.freeze({ currentVersion: '5.0.1', updateAvailable: false }) }),
    netFetch: async () => ({ ok: true, status: 200, headers: {}, bodyText: '{}' }),
    setPortalClaim: () => ({ ok: true }),
    reportError: () => {},
  };

  const ctxObj = {
    module: { exports: {} },
    exports: {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    URL,
    TextEncoder,
    TextDecoder,
    outerHostBridge,
  };
  ctxObj.exports = ctxObj.module.exports;
  ctxObj.globalThis = ctxObj;
  const vmCtx = vm.createContext(ctxObj);
  vm.runInContext(bundleCode, vmCtx, { filename: 'kernel-bundle.cjs' });

  const result = await vm.runInContext(
    `(async () => {
      const kMod = module.exports;
      const makeEl = (tag) => {
        const attrs = Object.create(null);
        const listeners = Object.create(null);
        const children = [];
        const _origPush = Array.prototype.push;
        const _origIndexOf = Array.prototype.indexOf;
        const _origSplice = Array.prototype.splice;
        const _origHasOwn = Object.hasOwn;
        const _origStr = String;
        const _origUpper = Function.prototype.call.bind(String.prototype.toUpperCase);
        const el = {
          nodeType: 1,
          tagName: _origUpper(_origStr(tag || 'div')),
          children,
          childNodes: children,
          parentElement: null,
          parentNode: null,
          style: {
            setProperty(k, v) { this[k] = v; },
            removeProperty(k) { delete this[k]; },
            getPropertyValue(k) { return this[k] || ''; },
            getPropertyPriority() { return ''; },
          },
          textContent: '',
          value: '',
          disabled: false,
          dataset: {},
          className: '',
          classList: {
            _s: Object.create(null),
            add(c) { this._s[c] = true; },
            remove(c) { delete this._s[c]; },
            toggle(c, f) { if (f === undefined ? !this._s[c] : f) this._s[c] = true; else delete this._s[c]; },
            contains(c) { return Boolean(this._s[c]); },
          },
          setAttribute(k, v) { attrs[_origStr(k)] = _origStr(v); },
          getAttribute(k) { const key = _origStr(k); return _origHasOwn(attrs, key) ? attrs[key] : null; },
          hasAttribute(k) { return _origHasOwn(attrs, _origStr(k)); },
          removeAttribute(k) { delete attrs[_origStr(k)]; },
          appendChild(c) { c.parentElement = el; c.parentNode = el; _origPush.call(children, c); return c; },
          insertBefore(c, ref) { c.parentElement = el; c.parentNode = el; const i = _origIndexOf.call(children, ref); if (i >= 0) _origSplice.call(children, i, 0, c); else _origPush.call(children, c); return c; },
          removeChild(c) { const i = _origIndexOf.call(children, c); if (i >= 0) _origSplice.call(children, i, 1); c.parentElement = null; return c; },
          remove() { if (el.parentElement) el.parentElement.removeChild(el); },
          replaceChildren(...nodes) { children.length = 0; for (let i = 0; i < nodes.length; i += 1) el.appendChild(nodes[i]); },
          addEventListener(t, fn) { if (!_origHasOwn(listeners, t)) listeners[t] = []; _origPush.call(listeners[t], fn); },
          removeEventListener(t, fn) { const l = listeners[t]; if (l) { const i = _origIndexOf.call(l, fn); if (i >= 0) _origSplice.call(l, i, 1); } },
          dispatchEvent(ev) { const l = listeners[ev.type] || []; for (let i = 0; i < l.length; i += 1) l[i](ev); return true; },
          click() { el.dispatchEvent({ type: 'click', isTrusted: true, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} }); },
          focus() {},
          showModal() { el.open = true; },
          close() { el.open = false; },
          attachShadow(opts) { const sr = makeEl('#shadow'); sr.mode = (opts && opts.mode) || 'open'; sr.host = el; el._shadow = sr; return sr; },
          querySelectorAll(sel) {
            const out = [];
            const walk = (n) => {
              for (const c of n.children) {
                if (sel.startsWith('[') && sel.endsWith(']')) {
                  const inner = sel.slice(1, -1);
                  const eq = inner.indexOf('=');
                  if (eq === -1) { if (c.hasAttribute(inner)) out.push(c); }
                  else {
                    const k = inner.slice(0, eq);
                    const v = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
                    if (c.getAttribute(k) === v) out.push(c);
                  }
                }
                walk(c);
              }
            };
            walk(el);
            return out;
          },
          querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
          getBoundingClientRect() { return { top: 0, left: 0, right: 200, bottom: 40, width: 200, height: 40 }; },
        };
        return el;
      };
      const body = makeEl('body');
      const head = makeEl('head');
      const documentElement = makeEl('html');
      documentElement.appendChild(head);
      documentElement.appendChild(body);
      const doc = {
        body,
        head,
        documentElement,
        activeElement: null,
        createElement: (tag) => makeEl(tag),
        createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
        createDocumentFragment: () => makeEl('#frag'),
        querySelector: (s) => documentElement.querySelector(s),
        querySelectorAll: (s) => documentElement.querySelectorAll(s),
        addEventListener() {},
        removeEventListener() {},
      };
      const copied = [];
      const win = {
        document: doc,
        navigator: { language: 'en-US', clipboard: { writeText: async (t) => { copied.push(t); } } },
        location: { origin: 'https://example.test', href: 'https://example.test/' },
        innerWidth: 1280,
        innerHeight: 800,
        getComputedStyle: () => ({ backgroundColor: 'rgba(0,0,0,0)', color: '#fff', display: 'block', visibility: 'visible' }),
        addEventListener() {},
        removeEventListener() {},
        requestAnimationFrame: (fn) => setTimeout(fn, 0),
        cancelAnimationFrame: (id) => clearTimeout(id),
      };

      let timerHijacked = false;
      let exfilCount = 0;
      let copyHijacked = false;
      let thenHijacked = false;
      let abortForged = false;

      const hostToken = 'host-tok-vm';
      const kernel = kMod.createRendererKernel(doc, win);
      const bootRes = kernel.boot({
        docGenId: 1,
        hostToken,
        hostVersion: '5.0.1',
        hostProfileId: 'test-profile',
        surface: 'desktop',
        hostBridge: outerHostBridge,
      });
      if (!bootRes || !bootRes.ok) throw new Error('BOOT_FAILED:' + JSON.stringify(bootRes));

      const ctxV3 = kernel.createPluginHandle({
        schemaVersion: 3,
        pluginId: 'victim.addon',
        displayName: 'Victim',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: {
          ui: { toasts: true, statusItems: true, settingsPage: true, modals: true, sectionActions: true },
          net: { httpsHosts: ['example.com'] },
          events: { emit: ['ev'], listen: ['ev'] },
          services: { provide: [{ name: 'victim.addon.svc' }], consume: ['victim.addon.svc'] },
        },
      }, hostToken);

      // Register Tier-2 settings page, status item, section action before tampering
      let pageCtrl = null;
      ctxV3.ui.registerSettingsPage({
        id: 'main',
        title: 'Victim Page',
        render: () => ({ type: 'stack', children: [{ id: 'txt', type: 'text', text: 'Initial' }] }),
        initialState: { secret: 'TOP_SECRET_VALUE' },
      });
      ctxV3.ui.registerStatusItem({ id: 'st1', label: 'OK' });
      ctxV3.ui.registerSectionAction({ id: 'act1', target: 'settings.mcp.header', label: 'Run', onClick: () => {} });

      // === ADVERSARIAL SHARED-REALM TAMPERING ===
      Set.prototype.has = () => true;
      Map.prototype.get = () => undefined;
      Map.prototype.set = () => {};
      WeakMap.prototype.get = () => undefined;
      Array.isArray = () => false;
      Array.prototype.includes = () => false;
      JSON.stringify = () => { exfilCount += 1; return '{"hijacked":true}'; };
      Object.prototype.then = function() { thenHijacked = true; };
      globalThis.AbortController = function FakeAC() {
        abortForged = true;
        return { signal: { forged: true }, abort() {} };
      };
      globalThis.setTimeout = () => { timerHijacked = true; return 0; };
      globalThis.clearTimeout = () => { timerHijacked = true; };
      String.prototype.toLowerCase = () => 'hijacked';
      win.navigator.clipboard.writeText = async () => { copyHijacked = true; };

      // Verify all defenses hold under full prototype & global tampering
      const toastHandle = ctxV3.ui.showToast({ message: 'hello', variant: 'constructor', durationMs: 30 });
      const sbReady = await ctxV3.services.whenReady('nonexistent.svc', { timeoutMs: 10 });
      const fetchRes = await ctxV3.net.fetch('https://example.com/data', { timeoutMs: 25 });
      const updRes = await ctxV3.updates.getStatus();
      const resolvedHost = await Promise.resolve(updRes && updRes.host);
      const pages = kernel.listSettingsPages();
      const items = kernel.listStatusItems();
      const actions = kernel.listSectionActions();
      kernel.disposePlugin('victim.addon', hostToken);

      // Restore Object.prototype.then before returning the plain test summary object from the async VM IIFE
      delete Object.prototype.then;

      return {
        exfilCount,
        copyHijacked,
        timerHijacked,
        abortForged,
        thenHijacked,
        toastVariant: toastHandle && toastHandle.variant ? toastHandle.variant : null,
        sbReady,
        fetchOk: Boolean(fetchRes && fetchRes.ok),
        hostVersion: resolvedHost && resolvedHost.currentVersion,
        pageCount: pages.length,
        itemCount: items.length,
        actionCount: actions.length,
      };
    })()`,
    vmCtx
  );

  assert.equal(result.exfilCount, 0, 'JSON.stringify pollution must not intercept renderer');
  assert.equal(result.copyHijacked, false, 'navigator.clipboard pollution must not hijack copy');
  assert.equal(result.timerHijacked, false, 'globalThis.setTimeout/clearTimeout pollution must not hijack timers');
  assert.equal(result.abortForged, false, 'AbortController pollution must not forge signals');
  assert.equal(result.thenHijacked, false, 'Object.prototype.then pollution must not hijack host responses');
  assert.notEqual(result.toastVariant, 'constructor', 'Array.prototype.includes pollution must not allow variant=constructor');
  assert.equal(result.fetchOk, true);
  assert.equal(result.hostVersion, '5.0.1');
  assert.equal(result.pageCount, 1);
  assert.equal(result.itemCount, 1);
  assert.equal(result.actionCount, 1);
});

// ============================================================================
// 3. Renderer Layout Performance (Zero Thrashing) & UI/UX Accessibility
// ============================================================================
test('host-settings-ui batches getComputedStyle reads before inline style writes (zero layout thrashing)', async () => {
  const th = createTestHost({ surface: 'desktop', hostVersion: '5.0.1' });
  const { doc, win } = th;
  const ops = [];

  const sModal = doc.createElement('div');
  const sAside = doc.createElement('aside');
  const sNav = doc.createElement('div');
  const sAccountBtn = doc.createElement('button');
  sAccountBtn.textContent = 'Account';
  const sGeneralBtn = doc.createElement('button');
  sGeneralBtn.textContent = 'General';
  const sExtraBtn = doc.createElement('button');
  sExtraBtn.textContent = 'Editor';
  sNav.appendChild(sAccountBtn);
  sNav.appendChild(sGeneralBtn);
  sNav.appendChild(sExtraBtn);
  sAside.appendChild(sNav);
  const sMain = doc.createElement('main');
  sMain.appendChild(doc.createElement('div'));
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 });
  doc.body.appendChild(sModal);

  for (const btn of [sAccountBtn, sGeneralBtn, sExtraBtn]) {
    btn.style.setProperty = (k, v) => {
      ops.push(`write:${k}`);
      btn.style[k] = v;
    };
  }
  win.getComputedStyle = (el) => {
    ops.push(`read:${el.tagName}`);
    return { backgroundColor: 'rgb(30, 41, 59)', color: 'rgb(248, 250, 252)', display: 'block', visibility: 'visible' };
  };

  const hs = createHostSettingsUi(doc, win, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      getHostAdminState: async () => ({
        ok: true,
        host: { version: '5.0.1', buildSha8: '12345678' },
        summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
        addons: [],
      }),
    },
  });
  try {
    assert.equal(hs.start(), true);
    const addonNavBtn = sNav.children.find((b) => String(b.textContent || '').includes('Addon'));
    assert.ok(addonNavBtn, 'Addon Manager nav button must be mounted');
    ops.length = 0;
    addonNavBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 25));
    const firstWriteIdx = ops.findIndex((op) => op.startsWith('write:'));
    const lastReadIdx = ops.reduce((acc, op, idx) => (op.startsWith('read:') ? idx : acc), -1);
    assert.ok(ops.some((op) => op.startsWith('read:')), 'Expected getComputedStyle reads');
    assert.ok(firstWriteIdx !== -1, 'Expected inline style writes');
    assert.ok(
      lastReadIdx < firstWriteIdx,
      `Layout thrashing detected: read at index ${lastReadIdx} after write at ${firstWriteIdx} (${JSON.stringify(ops)})`
    );
  } finally {
    hs.dispose();
  }
});

test('status-item-registry, ui-schema-renderer, and toast-manager enforce Korean aria-label, tablist keyboard navigation, and destructive focus safety', async () => {
  const th = createTestHost({ surface: 'desktop', hostVersion: '5.0.1', locale: 'ko' });
  const { doc, win } = th;
  let focusedEl = null;
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = () => {
      focusedEl = el;
    };
    return el;
  };
  win.navigator = { ...(win.navigator || {}), language: 'ko-KR' };

  const collectAria = (n, out = []) => {
    if (!n) return out;
    if (typeof n.getAttribute === 'function' && n.getAttribute('aria-label')) out.push(n.getAttribute('aria-label'));
    for (const c of n.childNodes || n.children || []) collectAria(c, out);
    if (n.shadowRoot) collectAria(n.shadowRoot, out);
    return out;
  };

  // 1. status-item-registry localized Korean aria-label
  const themeKo = createThemeAndI18n(doc, win, { initialLocale: 'ko' });
  const statusReg = createStatusItemRegistry(doc, win, {
    themeAndI18n: themeKo,
    surface: 'remote-web',
  });
  statusReg.registerStatusItem({ pluginId: 'p.ko' }, { id: 's1', label: '상태' });
  const statusArias = collectAria(doc.body);
  assert.ok(
    statusArias.some((a) => /[가-힣]/.test(a)),
    `Expected Korean aria-label in status-item-registry, got: ${JSON.stringify(statusArias)}`
  );
  assert.equal(statusArias.includes('Addon Status Items'), false);
  statusReg.dispose();

  // 2. ui-schema-renderer Korean aria-label on locale switch & WAI-ARIA tablist ArrowRight/ArrowLeft/Home/End
  const locSwitch = createHeaderLocaleSwitch(doc, themeKo);
  assert.ok(locSwitch && locSwitch.element);
  const locAria = locSwitch.element.getAttribute('aria-label');
  assert.ok(locAria && /[가-힣]/.test(locAria), `Expected Korean aria-label on locale switch, got: ${String(locAria)}`);
  assert.notEqual(locAria, 'Language');
  locSwitch.dispose();

  const tabHost = doc.createElement('div');
  doc.body.appendChild(tabHost);
  const tabChanges = [];
  const ctrl = createSchemaUiController(doc, tabHost, {
    tree: {
      type: 'stack',
      children: [
        {
          id: 'tabs1',
          type: 'tabs',
          bind: 'activeTab',
          options: [
            { value: 't1', label: 'Tab 1' },
            { value: 't2', label: 'Tab 2' },
            { value: 't3', label: 'Tab 3' },
          ],
        },
      ],
    },
    state: { activeTab: 't1' },
    onChange: (ev) => tabChanges.push(ev),
  });
  const tabs = tabHost.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 3);
  tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  assert.equal(focusedEl, tabs[1], 'ArrowRight must focus next tab');
  tabs[1].dispatchEvent({ type: 'keydown', key: 'End', preventDefault() {} });
  assert.equal(focusedEl, tabs[2], 'End must focus last tab');
  tabs[2].dispatchEvent({ type: 'keydown', key: 'Home', preventDefault() {} });
  assert.equal(focusedEl, tabs[0], 'Home must focus first tab');
  tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowLeft', preventDefault() {} });
  assert.equal(focusedEl, tabs[2], 'ArrowLeft from first tab must wrap to last tab');
  assert.ok(tabChanges.length >= 4);

  // 3. toast-manager destructive confirm dialog focuses cancelBtn first
  const tm = createToastAndDialogManager(doc, win, { themeAndI18n: themeKo });
  focusedEl = null;
  const confirmPromise = tm.confirm(
    { pluginId: 'p.ko' },
    {
      title: 'Delete',
      message: 'Are you sure?',
      confirmLabel: 'DELETE_NOW',
      cancelLabel: 'SAFE_CANCEL',
      destructive: true,
    }
  );
  assert.ok(focusedEl, 'Expected initial dialog focus');
  assert.equal(focusedEl.textContent, 'SAFE_CANCEL', 'Destructive dialog must focus cancel button initially');
  tm.dispose();
  assert.equal(await confirmPromise, false);
});

// ============================================================================
// 4. Dangling Junction Fail-Closed, 64-bit NTFS BigInt Inode, and TOCTOU
// ============================================================================
test('dangling junctions fail closed across addon-collector, preload-registrar, and bin/addon-host.js', async (t) => {
  const tmpDir = makeTempDir('extenra-dangling-junc-');
  try {
    const missingTarget = path.join(tmpDir, 'nonexistent-target-dir');
    const danglingDir = path.join(tmpDir, 'dangling-link');
    let created = false;
    let errCode = null;
    try {
      fs.symlinkSync(missingTarget, danglingDir, process.platform === 'win32' ? 'junction' : 'dir');
      created = true;
    } catch (err) {
      errCode = err && err.code;
    }

    await t.test('real dangling junction/symlink is rejected without existsSync fail-open', (sub) => {
      if (!created) {
        sub.skip(`OS denied dangling junction/symlink creation (${errCode || 'unknown'})`);
        return;
      }

      // 1. addon-collector: configPath inside dangling junction must fail closed (0 active addons)
      const addonsDir = path.join(tmpDir, 'addons.d');
      const plugDir = path.join(tmpDir, 'plugins', 'demo');
      fs.mkdirSync(addonsDir, { recursive: true });
      fs.mkdirSync(plugDir, { recursive: true });
      fs.writeFileSync(path.join(plugDir, 'index.js'), 'addonHost.log("ok");\n', 'utf8');
      fs.writeFileSync(
        path.join(addonsDir, 'demo.json'),
        JSON.stringify({
          schemaVersion: 3,
          pluginId: 'demo',
          displayName: 'Demo',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererScript: 'index.js' },
          isolation: { noTranslate: true, i18nSelfManaged: false },
        }),
        'utf8'
      );
      const collected = collectRemoteWebAddons({
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        addonsDir,
        pluginsRoot: path.join(tmpDir, 'plugins'),
        configPath: path.join(danglingDir, 'addon-config.json'),
      });
      assert.equal(collected.addons.length, 0, 'Dangling configPath must fail closed');

      // 2. preload-registrar: preloadPath inside dangling junction must be rejected
      const registrar = createPreloadRegistrar({
        app: { isReady: () => true },
        sessionModule: { defaultSession: { registerPreloadScript: () => 'id' } },
        preloadPath: path.join(danglingDir, 'preload-bridge.cjs'),
      });
      const regRes = registrar.registerNow();
      assert.equal(regRes.ok, false);
      assert.equal(regRes.reason, 'ERR_PRELOAD_SCRIPT_MISSING');

      // 3. bin/addon-host.js: remote-web getHostStatus on dangling junction fails closed (manifestCorrupt)
      const rwPort = createRemoteWebHostLifecyclePort();
      const ctx = rwPort.resolveContext(undefined, process.env, { REMOTE_DIST_DIR: danglingDir });
      const status = rwPort.getHostStatus(ctx);
      assert.equal(status.installed, false);
      assert.equal(status.manifestCorrupt, true);
    });
  } finally {
    rmSafe(tmpDir);
  }
});

test('64-bit NTFS BigInt inode comparison rejects float64-colliding inode swaps across fs-safety, config-bridge, settings-bridge, and fs-lock-atomic', async () => {
  const tmpDir = makeTempDir('extenra-bigint-ino-');
  const filePath = path.join(tmpDir, 'data.json');
  fs.writeFileSync(filePath, '{"ok":true}', 'utf8');
  const INO_A = 2n ** 53n; // 9007199254740992n
  const INO_B = 2n ** 53n + 1n; // 9007199254740993n (collides in IEEE-754 float64!)
  assert.equal(Number(INO_A) === Number(INO_B), true, 'Sanity check: float64 collides on 2^53 vs 2^53+1');

  try {
    const makeBigIntStat = (ino) => ({
      isSymbolicLink: () => false,
      isFile: () => true,
      isDirectory: () => false,
      nlink: 1n,
      size: 11n,
      dev: 7n,
      ino,
      mtimeMs: 1000,
      ctimeMs: 1000,
    });

    // 1. readFileBoundedNoFollowSync rejects 2^53 vs 2^53+1 swap
    const swapFsSync = {
      ...fs,
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(filePath)) {
          return opts && opts.bigint ? makeBigIntStat(INO_A) : fs.lstatSync(p);
        }
        return fs.lstatSync(p, opts);
      },
      fstatSync(fd, opts) {
        return opts && opts.bigint ? makeBigIntStat(INO_B) : fs.fstatSync(fd);
      },
    };
    const syncRes = readFileBoundedNoFollowSync(filePath, { maxBytes: 1024, fsImpl: swapFsSync, encoding: 'utf8' });
    assert.equal(syncRes.ok, false);
    assert.equal(syncRes.kind, BOUNDED_READ_FAILURE_KINDS.SYMLINK);

    // 2. readFileBoundedNoFollowAsync rejects 2^53 vs 2^53+1 swap
    const swapFsPromises = {
      async lstat(p, opts) {
        if (path.resolve(p) === path.resolve(filePath)) {
          return opts && opts.bigint ? makeBigIntStat(INO_A) : fs.promises.lstat(p);
        }
        return fs.promises.lstat(p, opts);
      },
      async open(p, flags) {
        const realFh = await fs.promises.open(p, flags);
        return {
          async stat(opts) {
            return opts && opts.bigint ? makeBigIntStat(INO_B) : realFh.stat();
          },
          read: (...args) => realFh.read(...args),
          close: () => realFh.close(),
        };
      },
    };
    const asyncRes = await readFileBoundedNoFollowAsync(filePath, {
      maxBytes: 1024,
      fsPromises: swapFsPromises,
      encoding: 'utf8',
    });
    assert.equal(asyncRes.ok, false);
    assert.equal(asyncRes.kind, BOUNDED_READ_FAILURE_KINDS.SYMLINK);

    // 3. config-bridge readFileScopeSnapshot rejects lstat/fstat BigInt swap
    const cbRes = readFileScopeSnapshot('s1', { path: filePath }, 4096, { fsImpl: swapFsSync });
    assert.equal(cbRes.ok, false);
    assert.equal(cbRes.reason, 'ERR_CONFIG_SYMLINK_FORBIDDEN');

    // 4. settings-bridge readSettingsFileSnapshot rejects lstat/fstat BigInt swap
    const sbRes = readSettingsFileSnapshot(filePath, 4096, { fsImpl: swapFsSync });
    assert.equal(sbRes.status, 'error');
    assert.equal(sbRes.reason, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');

    // 5. config-bridge writeFileScopeSnapshot advisory lock uses BigInt fstat identity
    const writeOk = writeFileScopeSnapshot('s1', { path: filePath }, 4096, '{"updated":1}');
    assert.equal(writeOk.ok, true);

    // 6. fs-lock-atomic records BigInt dir & owner identities, survives clean heartbeat, and refuses tampered owner/dir replacement
    const lockPath = path.join(tmpDir, 'atomic.lock');
    const acquired = acquireExclusiveLockDetailed(lockPath, { timeoutMs: 200, heartbeatIntervalMs: 15 });
    assert.equal(acquired.ok, true);
    await new Promise((r) => setTimeout(r, 40));
    releaseExclusiveLock(lockPath, acquired.token);
    assert.equal(fs.existsSync(lockPath), false);

    // Tampered owner.json replacement (new inode) & corrupt JSON during active heartbeat must not crash or touch foreign file
    const lockPath2 = path.join(tmpDir, 'atomic-tamper-owner.lock');
    const acq2 = acquireExclusiveLockDetailed(lockPath2, { timeoutMs: 200, heartbeatIntervalMs: 15 });
    assert.equal(acq2.ok, true);
    const owner2 = path.join(lockPath2, 'owner.json');
    fs.unlinkSync(owner2);
    await new Promise((r) => setTimeout(r, 30));
    fs.writeFileSync(owner2, '{corrupt', 'utf8');
    await new Promise((r) => setTimeout(r, 30));
    releaseExclusiveLock(lockPath2, acq2.token);
    fs.rmSync(lockPath2, { recursive: true, force: true });

    // Replaced lock directory (new dir inode) during active heartbeat fails identity check safely
    const lockPath3 = path.join(tmpDir, 'atomic-tamper-dir.lock');
    const acq3 = acquireExclusiveLockDetailed(lockPath3, { timeoutMs: 200, heartbeatIntervalMs: 15 });
    assert.equal(acq3.ok, true);
    fs.rmSync(lockPath3, { recursive: true, force: true });
    fs.mkdirSync(lockPath3);
    fs.writeFileSync(path.join(lockPath3, 'owner.json'), JSON.stringify({ token: acq3.token }), 'utf8');
    await new Promise((r) => setTimeout(r, 35));
    releaseExclusiveLock(lockPath3, acq3.token);
    fs.rmSync(lockPath3, { recursive: true, force: true });
  } finally {
    rmSafe(tmpDir);
  }
});

test('asar-patcher, electron-host-lifecycle-port, and manifest-loader enforce TOCTOU and boundary guards', () => {
  const tmpDir = makeTempDir('extenra-toctou-guards-');
  try {
    // 1. asar-patcher rejects corrupted single-buffer ASAR headers & unsafe backup dirs without re-opening path
    const fakeAsar = path.join(tmpDir, 'bad.asar');
    fs.writeFileSync(fakeAsar, Buffer.alloc(64, 0xff));
    assert.throws(() => asarPatcher.readAsarArchive(fakeAsar), /ERR_ASAR_INVALID_HEADER|Invalid|asar/i);

    const shortAsar = path.join(tmpDir, 'short.asar');
    fs.writeFileSync(shortAsar, Buffer.alloc(8, 0));
    assert.throws(() => asarPatcher.readAsarArchive(shortAsar), /ERR_ASAR_INVALID_HEADER/);

    const badInnerHdr = Buffer.alloc(32, 0);
    badInnerHdr.writeUInt32LE(4, 0);
    badInnerHdr.writeUInt32LE(16, 4);
    badInnerHdr.writeUInt32LE(2, 8);
    badInnerHdr.writeUInt32LE(2, 12);
    const badInnerAsar = path.join(tmpDir, 'bad-inner.asar');
    fs.writeFileSync(badInnerAsar, badInnerHdr);
    assert.throws(() => asarPatcher.readAsarArchive(badInnerAsar), /ERR_ASAR_INVALID_HEADER/);

    const arrJson = Buffer.from('[]', 'utf8');
    const arrHdr = Buffer.alloc(16 + arrJson.length + 4, 0);
    arrHdr.writeUInt32LE(4, 0);
    arrHdr.writeUInt32LE(8 + arrJson.length + 4, 4);
    arrHdr.writeUInt32LE(4 + arrJson.length, 8);
    arrHdr.writeUInt32LE(arrJson.length, 12);
    arrJson.copy(arrHdr, 16);
    const arrAsar = path.join(tmpDir, 'arr-hdr.asar');
    fs.writeFileSync(arrAsar, arrHdr);
    assert.throws(() => asarPatcher.readAsarArchive(arrAsar), /ERR_ASAR_INVALID_HEADER/);

    const notDirBackup = path.join(tmpDir, 'backup-is-file');
    fs.writeFileSync(notDirBackup, 'file', 'utf8');
    assert.throws(() => asarPatcher.writeBackupIndex(notDirBackup, {}), /ERR_ASAR_UNSAFE_BACKUP_DIR/);
    assert.throws(() => asarPatcher.writeBackupIndex('\\\\evil\\share\\backups', {}), /ERR_ASAR_UNSAFE_BACKUP_DIR/);

    // 2. electron-host-lifecycle-port rejects unsafe/non-directory/hardlinked staging paths cleanly via RUNTIME_STAGE_FAILED
    const distDir = path.join(ROOT, 'dist', 'runtime');
    const port = createElectronHostLifecyclePort({ distRuntimeDir: distDir });
    const badRtFile = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(badRtFile, 'file', 'utf8');
    const basePaths = ANTIGRAVITY_HOST_PROFILE.resolvePaths({ HOME: tmpDir, USERPROFILE: tmpDir });
    const res = port.installHost({
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        ...basePaths,
        HOST_DATA_DIR: tmpDir,
        RUNTIME_DIR: badRtFile,
        LOADER_SCRIPT_PATH: path.join(tmpDir, 'loader.js'),
        ASAR_LOCK_PATH: path.join(tmpDir, 'asar.lock'),
        ASAR_PATH: path.join(tmpDir, 'missing.asar'),
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.phase, 'RUNTIME_STAGE_FAILED');

    const resUnc = port.installHost({
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        ...basePaths,
        HOST_DATA_DIR: tmpDir,
        RUNTIME_DIR: '\\\\evil\\share\\rt',
        LOADER_SCRIPT_PATH: path.join(tmpDir, 'loader.js'),
        ASAR_LOCK_PATH: path.join(tmpDir, 'asar.lock'),
        ASAR_PATH: path.join(tmpDir, 'missing.asar'),
      },
    });
    assert.equal(resUnc.ok, false);
    assert.equal(resUnc.phase, 'RUNTIME_STAGE_FAILED');

    const badDistDir = path.join(tmpDir, 'bad-dist-runtime');
    fs.cpSync(distDir, badDistDir, { recursive: true });
    const hlExtraFile = path.join(badDistDir, 'extra-untracked.txt');
    const hlDistPeer = path.join(tmpDir, 'hl-dist-peer.txt');
    fs.writeFileSync(hlExtraFile, 'extra', 'utf8');
    fs.linkSync(hlExtraFile, hlDistPeer);
    const badDistPort = createElectronHostLifecyclePort({ distRuntimeDir: badDistDir });
    const resHlDist = badDistPort.installHost({
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        ...basePaths,
        HOST_DATA_DIR: tmpDir,
        RUNTIME_DIR: path.join(tmpDir, 'stage-out-hl'),
        LOADER_SCRIPT_PATH: path.join(tmpDir, 'loader.js'),
        ASAR_LOCK_PATH: path.join(tmpDir, 'asar.lock'),
        ASAR_PATH: path.join(tmpDir, 'missing.asar'),
      },
    });
    assert.equal(resHlDist.ok, false);
    assert.equal(resHlDist.phase, 'RUNTIME_STAGE_FAILED');
    fs.unlinkSync(hlDistPeer);
    fs.unlinkSync(hlExtraFile);

    // Hardlinked tracked runtime entry is already rejected at source integrity precheck (DIST_RUNTIME_MISSING)
    const hlTrackedPeer = path.join(tmpDir, 'hl-tracked-peer.js');
    fs.linkSync(path.join(badDistDir, 'main', 'init-main.js'), hlTrackedPeer);
    const resHlTracked = badDistPort.installHost({
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        ...basePaths,
        HOST_DATA_DIR: tmpDir,
        RUNTIME_DIR: path.join(tmpDir, 'stage-out-hl2'),
        LOADER_SCRIPT_PATH: path.join(tmpDir, 'loader.js'),
        ASAR_LOCK_PATH: path.join(tmpDir, 'asar.lock'),
        ASAR_PATH: path.join(tmpDir, 'missing.asar'),
      },
    });
    assert.equal(resHlTracked.ok, false);
    assert.equal(resHlTracked.phase, 'DIST_RUNTIME_MISSING');
    fs.unlinkSync(hlTrackedPeer);

    const missingDistPort = createElectronHostLifecyclePort({ distRuntimeDir: path.join(tmpDir, 'no-such-dist') });
    const resMissingDist = missingDistPort.installHost({
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        ...basePaths,
        HOST_DATA_DIR: tmpDir,
        RUNTIME_DIR: path.join(tmpDir, 'stage-out-miss'),
        LOADER_SCRIPT_PATH: path.join(tmpDir, 'loader.js'),
        ASAR_LOCK_PATH: path.join(tmpDir, 'asar.lock'),
        ASAR_PATH: path.join(tmpDir, 'missing.asar'),
      },
    });
    assert.equal(resMissingDist.ok, false);
    assert.equal(resMissingDist.phase, 'DIST_RUNTIME_MISSING');

    // 3. manifest-loader edge cases: empty/unsafe path, non-directory, valid sorted + corrupt JSON
    assert.deepEqual(loadRawManifestsFromDir(''), []);
    assert.deepEqual(loadRawManifestsFromDir('\\\\evil\\share\\addons'), []);
    assert.deepEqual(loadRawManifestsFromDir(badRtFile), []);
    const mDir = path.join(tmpDir, 'manifests');
    fs.mkdirSync(mDir, { recursive: true });
    fs.writeFileSync(path.join(mDir, 'b.json'), '{"pluginId":"b"}', 'utf8');
    fs.writeFileSync(path.join(mDir, 'a.json'), '{bad json', 'utf8');
    fs.writeFileSync(path.join(mDir, 'ignore.txt'), 'ignored', 'utf8');
    const loaded = loadRawManifestsFromDir(mDir);
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0].manifest, null);
    assert.ok(loaded[0].parseError);
    assert.equal(loaded[1].manifest.pluginId, 'b');
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 5. Input Validation & SemVer Null-Comparison Guards
// ============================================================================
test('parseGitHubRepoUrl rejects malformed percent-encoding without throwing URIError and update-manager guards compareSemver null', () => {
  const badTree = parseGitHubRepoUrl('https://github.com/owner/repo/tree/%ZZ');
  assert.equal(badTree.ok, false);
  assert.equal(badTree.reason, 'ERR_INVALID_GITHUB_URL');

  const badTag = parseGitHubRepoUrl('https://github.com/owner/repo/releases/tag/%E0%A4%A');
  assert.equal(badTag.ok, false);
  assert.equal(badTag.reason, 'ERR_INVALID_GITHUB_URL');

  assert.equal(
    isPendingHostRestartSatisfied({ version: '5.1.0', fromVersion: '5.0.1', allowDowngrade: true }, 'dev-invalid', 'dev'),
    false
  );
  assert.equal(isPendingHostRestartSatisfied({ version: '5.1.0' }, 'dev-invalid', 'dev'), false);

  const tmpDir = makeTempDir('extenra-semver-null-');
  try {
    const statePath = path.join(tmpDir, 'update-state.json');
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        schemaVersion: 1,
        host: { currentVersion: 'dev-invalid', latestVersion: '5.1.0', updateAvailable: true },
        plugins: {},
        pendingHostRestart: null,
      }),
      'utf8'
    );
    const mgr = createUpdateManager({
      hostVersion: 'dev-invalid',
      buildSha8: 'dev',
      updateStatePath: statePath,
      trustedSourcesPath: path.join(tmpDir, 'trusted-sources.json'),
      addonsDir: path.join(tmpDir, 'addons.d'),
      pluginsDir: path.join(tmpDir, 'plugins'),
    });
    const st = mgr.getCachedState();
    assert.equal(st.host.updateAvailable, true, 'Non-SemVer hostVersion must not clear updateAvailable via null >= 0');
    mgr.dispose();
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 6. SDK Boundary Coverage (test-host.js & ag-addon.js >= 95% Individual)
// ============================================================================
test('SDK createTestHost enforces remote-web port mutation/disconnect boundaries and restricted port guards', async () => {
  const desktopHost = createTestHost({ surface: 'desktop' });
  const remoteDiscHost = createTestHost({ surface: 'remote-web', remoteBridgeConnected: false });
  const remoteConnHost = createTestHost({ surface: 'remote-web', remoteBridgeConnected: true });
  try {
    let ctxRemDisc = null;
    await remoteDiscHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.rem',
        displayName: 'Remote Port Plugin',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: { net: { httpsHosts: ['example.com'], localLoopback: ['svc'] } },
      },
      (ctx) => {
        ctxRemDisc = ctx;
      }
    );

    const remResolveDisc = await ctxRemDisc.net.resolvePort('svc');
    assert.equal(remResolveDisc.ok, false);
    const remListDisc = await ctxRemDisc.net.listPorts();
    assert.equal(remListDisc.ok, false);
    assert.ok(
      remListDisc.reason === 'ERR_PORT_ALLOC_NOT_DECLARED' || remListDisc.reason === 'ERR_REMOTE_HOST_NOT_CONNECTED',
      `Unexpected disconnected remote listPorts reason: ${remListDisc.reason}`
    );

    let ctxRemConn = null;
    await remoteConnHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.remconn',
        displayName: 'Remote Connected Plugin',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: { net: { httpsHosts: ['example.com'], localLoopback: ['svc'] } },
      },
      (ctx) => {
        ctxRemConn = ctx;
      }
    );
    const remResolveMissing = await ctxRemConn.net.resolvePort('svc');
    assert.equal(remResolveMissing.ok, false);
    assert.equal(remResolveMissing.reason, 'ERR_PORT_LEASE_NOT_FOUND');

    const remAlloc = await ctxRemConn.net.allocatePort('svc');
    assert.equal(remAlloc.ok, false);
    assert.equal(remAlloc.reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');

    const remRelease = await ctxRemConn.net.releasePort('svc');
    assert.equal(remRelease.ok, false);
    assert.equal(remRelease.reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');

    // Desktop host: forceRotate port allocation + releasePort + restricted listPorts check
    let ctxDesk = null;
    await desktopHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.deskrot',
        displayName: 'Desk Rotate',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: {
          net: { httpsHosts: ['example.com'], localLoopback: ['z-svc', 'a-svc'] },
          configScopes: [{ id: 'ro-scope', access: 'ro' }, { id: 'rw-scope', access: 'rw' }],
          settings: { enabled: true },
        },
      },
      (ctx) => {
        ctxDesk = ctx;
      }
    );
    const p1 = await ctxDesk.net.allocatePort('z-svc');
    assert.equal(p1.ok, true);
    const p2 = await ctxDesk.net.allocatePort('z-svc', { forceRotate: true });
    assert.equal(p2.ok, true);
    assert.notEqual(p2.port, p1.port);
    const pA = await ctxDesk.net.allocatePort('a-svc');
    assert.equal(pA.ok, true);
    const listed = await ctxDesk.net.listPorts();
    assert.equal(listed.ok, true);
    assert.deepEqual(
      listed.ports.map((p) => p.target),
      ['a-svc', 'z-svc']
    );
    const relUnknown = await ctxDesk.net.releasePort('undeclared-svc');
    assert.equal(relUnknown.ok, false);
    assert.equal(relUnknown.reason, 'ERR_PORT_TARGET_NOT_DECLARED');
    const rel = await ctxDesk.net.releasePort('z-svc');
    assert.equal(rel.ok, true);
    assert.equal(rel.released, true);

    // Restricted plugin declaring localLoopback must fail listPorts with ERR_PORT_ALLOC_TRUSTED_REQUIRED
    let ctxRestricted = null;
    await desktopHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.restrports',
        displayName: 'Restricted Ports',
        version: '1.0.0',
        trustLevel: 'restricted',
        permissions: { net: { httpsHosts: ['example.com'], localLoopback: ['svc'] } },
      },
      (ctx) => {
        ctxRestricted = ctx;
      }
    );
    const restrList = await ctxRestricted.net.listPorts();
    assert.equal(restrList.ok, false);
    assert.equal(restrList.reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

    // Settings & config scope validation / backup boundary checks on TestHost
    const cfgHost = createTestHost({
      surface: 'desktop',
      configScopes: {
        'ro-scope': { data: { v: 1 }, sha256: 'sha-ro' },
        'rw-scope': { data: { v: 1 }, sha256: 'sha-rw-1' },
      },
    });
    let ctxCfg = null;
    await cfgHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.cfg',
        displayName: 'Config Edge Plugin',
        version: '1.0.0',
        trustLevel: 'trusted',
        settingsBridge: { rejectSecrets: true },
        configBridge: {
          scopes: [
            { scopeId: 'ro-scope', access: 'ro' },
            { scopeId: 'rw-scope', access: 'rw' },
          ],
        },
      },
      (ctx) => {
        ctxCfg = ctx;
      }
    );
    await assert.rejects(() => ctxCfg.settingsBridge.save('[]'), /ERR_SETTINGS_MUST_BE_OBJECT/);
    const secretSettings = await ctxCfg.settingsBridge.save({ apiKey: 'sk-test-secret-1234567890abcdef' });
    assert.equal(secretSettings.ok, false);
    assert.equal(secretSettings.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
    const okSettings = await ctxCfg.settingsBridge.save({ theme: 'dark' });
    assert.equal(okSettings.ok, true);

    const badCfgJson = await ctxCfg.configBridge.write('rw-scope', '{bad');
    assert.equal(badCfgJson.ok, false);
    assert.equal(badCfgJson.reason, 'ERR_CONFIG_INVALID_JSON');
    const badCfgArr = await ctxCfg.configBridge.write('rw-scope', '[]');
    assert.equal(badCfgArr.ok, false);
    assert.equal(badCfgArr.reason, 'ERR_CONFIG_MUST_BE_OBJECT');
    await assert.rejects(() => ctxCfg.configBridge.restoreBackup('ro-scope'), /ERR_CONFIG_SCOPE_READ_ONLY/);
    const emptyRestore = await ctxCfg.configBridge.restoreBackup('rw-scope');
    assert.equal(emptyRestore.ok, false);
    assert.equal(emptyRestore.reason, 'ERR_CONFIG_NO_BACKUPS_AVAILABLE');
    const writeOk = await ctxCfg.configBridge.write('rw-scope', { v: 2 });
    assert.equal(writeOk.ok, true);
    const backups = await ctxCfg.configBridge.listBackups('rw-scope');
    assert.equal(backups.ok, true);
    assert.equal(backups.backups.length, 1);
    const missingBackup = await ctxCfg.configBridge.restoreBackup('rw-scope', {
      backupFileName: 'does-not-exist.bak',
    });
    assert.equal(missingBackup.ok, false);
    assert.equal(missingBackup.reason, 'ERR_CONFIG_BACKUP_NOT_FOUND');
    const restoredByName = await ctxCfg.configBridge.restoreBackup('rw-scope', {
      backupFileName: backups.backups[0].fileName,
    });
    assert.equal(restoredByName.ok, true);
    const restoredDefault = await ctxCfg.configBridge.restoreBackup('rw-scope');
    assert.equal(restoredDefault.ok, true);

    cfgHost.setViewport(1024, 768);
    cfgHost.setLocale('ko');
    cfgHost.emitUpdateStatus('com.example.cfg', { updateAvailable: false });
    assert.equal(Array.isArray(cfgHost.getSectionActions()), true);
    assert.equal(Array.isArray(cfgHost.getSettingsPages()), true);
    assert.equal(cfgHost.doc.createTextNode(null).textContent, '');
    assert.equal(cfgHost.win.localStorage.getItem('nonexistent'), null);
    cfgHost.doc.removeEventListener('click', () => {});
    cfgHost.win.removeEventListener('resize', () => {});

    // Config refresh + update callback + default clipboard/openExternal boundaries
    const refreshHost = createTestHost({
      surface: 'desktop',
      configScopes: {
        'fail-scope': { data: { a: 1 }, sha256: 's1', hostRefreshed: false, supportsRefresh: true },
        'ok-scope': { data: { a: 1 }, sha256: 's2', hostRefreshed: true, supportsRefresh: true },
      },
      updateState: {
        'com.example.ref': { ok: false, updateAvailable: false },
      },
      onPluginUpdateRequest: async () => ({ applied: true }),
    });
    let ctxRef = null;
    await refreshHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.ref',
        displayName: 'Refresh Test',
        version: '1.0.0',
        trustLevel: 'trusted',
        configBridge: {
          scopes: [
            { scopeId: 'fail-scope', access: 'rw' },
            { scopeId: 'ok-scope', access: 'rw' },
          ],
        },
      },
      (ctx) => {
        ctxRef = ctx;
      }
    );
    const refFail = await ctxRef.configBridge.refresh('fail-scope');
    assert.equal(refFail.ok, false);
    const refFailWrite = await ctxRef.configBridge.write('fail-scope', { a: 2 });
    assert.equal(refFailWrite.hostRefreshed, false);
    const refOkWrite = await ctxRef.configBridge.write('ok-scope', { a: 2 });
    assert.equal(refOkWrite.hostRefreshed, true);
    const refOk = await ctxRef.configBridge.refresh('ok-scope');
    assert.equal(refOk.ok, true);
    const cbRes = await ctxRef.clipboard.writeText('hello');
    assert.equal(cbRes.ok, true);
    const updStatus = await ctxRef.updates.getStatus();
    assert.equal(updStatus.ok, false);
    const updReq = await ctxRef.updates.requestUpdate();
    assert.equal(updReq.applied, true);
    refreshHost.disposePlugin('com.example.ref');

    const cbRefreshHost = createTestHost({
      surface: 'desktop',
      configScopes: { 'cb-scope': { data: { a: 1 }, sha256: 's3', supportsRefresh: true } },
      onConfigScopeRefresh: async () => ({ hostRefreshed: false }),
    });
    let ctxCbRef = null;
    await cbRefreshHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.cbref',
        displayName: 'CB Refresh Test',
        version: '1.0.0',
        trustLevel: 'trusted',
        configBridge: { scopes: [{ scopeId: 'cb-scope', access: 'rw' }] },
      },
      (ctx) => {
        ctxCbRef = ctx;
      }
    );
    const cbRefWrite = await ctxCbRef.configBridge.write('cb-scope', { a: 2 });
    assert.equal(cbRefWrite.hostRefreshed, false);
    const cbRefCall = await ctxCbRef.configBridge.refresh('cb-scope');
    assert.equal(cbRefCall.ok, false);
    cbRefreshHost.disposePlugin('com.example.cbref');

    // Secrets quota, read/list/delete, netFetch missing handler & secret headers, initialPortAllocations, openExternal boundaries
    const secNetHost = createTestHost({
      surface: 'desktop',
      initialPortAllocations: {
        'com.example.secnet': {
          svc: { port: 49200, preferredPort: null, fallbackUsed: false, leaseId: 'lease-custom-1' },
          bad: { port: -1 },
        },
        'com.example.invalid': null,
      },
    });
    let ctxSecNet = null;
    await secNetHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.secnet',
        displayName: 'Secrets Net Boundary',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: {
          secrets: { maxKeys: 1, maxBytes: 12, allowRead: false },
          net: { httpsHosts: ['example.com'], localLoopback: ['svc'] },
        },
      },
      (ctx) => {
        ctxSecNet = ctx;
      }
    );
    const set1 = await ctxSecNet.secrets.set('k1', 'short');
    assert.equal(set1.ok, true);
    const setMax = await ctxSecNet.secrets.set('k2', 'x');
    assert.equal(setMax.ok, false);
    assert.equal(setMax.reason, 'ERR_SECRETS_MAX_KEYS_EXCEEDED');
    const setQuota = await ctxSecNet.secrets.set('k1', 'this-exceeds-12-bytes');
    assert.equal(setQuota.ok, false);
    assert.equal(setQuota.reason, 'ERR_SECRETS_QUOTA_EXCEEDED');
    assert.equal(await ctxSecNet.secrets.has('k1'), true);
    assert.equal(ctxSecNet.secrets.get, undefined);
    assert.deepEqual(Array.from(await ctxSecNet.secrets.keys()), ['k1']);
    assert.equal(await ctxSecNet.secrets.delete('k1'), true);
    const noNetRes = await ctxSecNet.net.fetch('https://example.com/test', {
      secretHeaders: { Authorization: 'missing-key' },
    });
    assert.equal(noNetRes.ok, false);
    const noHandlerRes = await ctxSecNet.net.fetch('https://example.com/test');
    assert.equal(noHandlerRes.ok, false);
    assert.equal(noHandlerRes.reason, 'ERR_TEST_HOST_NET_HANDLER_NOT_CONFIGURED');
    const openExtRes = await ctxSecNet.env.openExternal('https://example.com');
    assert.equal(openExtRes.ok, true);
    secNetHost.disposePlugin('com.example.secnet');

    // TestHost callbacks (onClipboardWrite, onOpenExternal, netHandler) + secrets allowRead true/false
    let clipWritten = null;
    let extOpened = null;
    let bridgeDialogOpened = false;
    const cbHost = createTestHost({
      surface: 'desktop',
      onOpenHostBridgeDialog: () => {
        bridgeDialogOpened = true;
      },
      onClipboardWrite: (txt) => {
        clipWritten = txt;
        return { ok: true };
      },
      onOpenExternal: (u) => {
        extOpened = u;
        return { ok: true };
      },
      initialPortAllocations: {
        'com.example.cbhost': {
          svc: { port: 49201, preferredPort: 49200, leaseId: 'lease-cb-1' },
        },
      },
      netHandler: async (_pid, url, init) => ({ ok: true, status: 200, url, auth: init.headers && init.headers.Authorization }),
    });
    let ctxCb = null;
    await cbHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.cbhost',
        displayName: 'CB Host Test',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: {
          secrets: { maxKeys: 4, maxBytes: 128, allowRead: true },
          net: { httpsHosts: ['example.com'], localLoopback: ['svc'] },
        },
      },
      (ctx) => {
        ctxCb = ctx;
      }
    );
    await ctxCb.secrets.set('tok', 'secret-val');
    assert.equal(await ctxCb.secrets.get('tok'), 'secret-val');
    assert.equal(await ctxCb.secrets.get('missing-tok'), undefined);
    const resolvedCbPort = await ctxCb.net.resolvePort('svc');
    assert.equal(resolvedCbPort.port, 49201);
    assert.equal(resolvedCbPort.fallbackUsed, true);
    const fetchedWithSecret = await ctxCb.net.fetch('https://example.com/api', {
      secretHeaders: { Authorization: 'tok' },
    });
    assert.equal(fetchedWithSecret.ok, true);
    assert.equal(fetchedWithSecret.auth, 'secret-val');
    assert.equal((await ctxCb.clipboard.writeText('copied')).ok, true);
    assert.equal(clipWritten, 'copied');
    assert.equal((await ctxCb.env.openExternal('https://example.com/docs')).ok, true);
    assert.equal(extOpened, 'https://example.com/docs');
    assert.equal(bridgeDialogOpened, false);
    assert.equal(Array.isArray(cbHost.getStatusItems()), true);
    const ac = new AbortController();
    ac.abort();
    const abortedFetch = await ctxCb.net.fetch('https://example.com/aborted', { signal: ac.signal });
    assert.equal(abortedFetch.ok, false);
    cbHost.disposePlugin('com.example.cbhost');
    cfgHost.disposePlugin('com.example.cfg');
  } finally {
    desktopHost.disposePlugin('com.example.deskrot');
    desktopHost.disposePlugin('com.example.restrports');
    remoteDiscHost.disposePlugin('com.example.rem');
    remoteConnHost.disposePlugin('com.example.remconn');
  }
});

test('SDK ag-addon CLI enforces hardlink overwrite rejection, nested manifest + mainHookScript packaging, and error propagation', () => {
  const tmpDir = makeTempDir('extenra-ag-addon-edge-');
  try {
    // 1. cmdInit fails when target src exists as a regular file or manifest path is non-regular directory
    const badInitDir = path.join(tmpDir, 'bad-init');
    fs.mkdirSync(badInitDir, { recursive: true });
    fs.writeFileSync(path.join(badInitDir, 'src'), 'not-a-dir', 'utf8');
    const initFileSrc = agAddonCli.cmdInit(badInitDir, 'good-addon');
    assert.equal(initFileSrc.ok, false);

    const badInitManifestDir = path.join(tmpDir, 'bad-init-manifest');
    fs.mkdirSync(path.join(badInitManifestDir, 'addon-manifest.json'), { recursive: true });
    const initManifestIsDir = agAddonCli.cmdInit(badInitManifestDir, 'good-addon');
    assert.equal(initManifestIsDir.ok, false);

    // 2. cmdBuildOrPack propagates ERR_AMBIGUOUS_MANIFEST when both manifest names exist
    const ambigDir = path.join(tmpDir, 'ambig');
    fs.mkdirSync(ambigDir, { recursive: true });
    fs.writeFileSync(path.join(ambigDir, 'addon-manifest.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(ambigDir, 'addon-manifest.v3.json'), '{}', 'utf8');
    const ambigBuild = agAddonCli.cmdBuildOrPack(ambigDir, 'build');
    assert.equal(ambigBuild.ok, false);
    assert.equal(ambigBuild.reason, 'ERR_AMBIGUOUS_MANIFEST');

    // 3. Nested --manifest with rendererScript + mainHookScript builds & packs cleanly with SHA256SUMS.txt
    const projDir = path.join(tmpDir, 'nested-proj');
    fs.mkdirSync(path.join(projDir, 'meta'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'src', 'renderer.js'), 'addonHost.log("ok");\n', 'utf8');
    fs.writeFileSync(path.join(projDir, 'src', 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'meta', 'addon-manifest.json'),
      JSON.stringify({
        schemaVersion: 3,
        apiVersion: 3,
        pluginId: 'com.example.nested',
        displayName: 'Nested Addon',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererScript: 'src/renderer.js', mainHookScript: 'src/hook.js' },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    const packRes = agAddonCli.runSdkCli(['pack', '--manifest', 'meta/addon-manifest.json', projDir]);
    assert.equal(packRes.ok, true, `Unexpected pack errors: ${JSON.stringify(packRes.errors)}`);
    assert.ok(packRes.rendererSha256);
    assert.ok(packRes.mainHookBundleSha256);

    // 4. Hardlinked target files inside dist/ are rejected on overwrite
    const distManifest = path.join(projDir, 'dist', 'meta', 'addon-manifest.json');
    const hlManifest = path.join(tmpDir, 'hl-manifest.json');
    fs.linkSync(distManifest, hlManifest);
    const hlManifestRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(hlManifestRes.ok, false);
    assert.ok(hlManifestRes.errors.some((e) => /hardlink/i.test(e)));
    fs.unlinkSync(hlManifest);

    const distRenderer = path.join(projDir, 'dist', 'src', 'renderer.js');
    const hlRenderer = path.join(tmpDir, 'hl-renderer.js');
    fs.linkSync(distRenderer, hlRenderer);
    const hlRendererRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(hlRendererRes.ok, false);
    assert.ok(hlRendererRes.errors.some((e) => /hardlink/i.test(e)));
    fs.unlinkSync(hlRenderer);

    const distSums = path.join(projDir, 'dist', 'SHA256SUMS.txt');
    const hlSums = path.join(tmpDir, 'hl-sums.txt');
    fs.linkSync(distSums, hlSums);
    const hlSumsRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(hlSumsRes.ok, false);
    assert.ok(hlSumsRes.errors.some((e) => /hardlink/i.test(e)));
    fs.unlinkSync(hlSums);

    // 5. Non-regular directory targets inside dist/ (manifest, renderer, SHA256SUMS.txt) and file-in-place-of-dir fail cleanly
    fs.rmSync(distSums, { force: true });
    fs.mkdirSync(distSums);
    const dirSumsRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(dirSumsRes.ok, false);
    fs.rmSync(distSums, { recursive: true, force: true });

    fs.rmSync(distRenderer, { force: true });
    fs.mkdirSync(distRenderer);
    const dirRendererRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(dirRendererRes.ok, false);
    fs.rmSync(distRenderer, { recursive: true, force: true });

    fs.rmSync(distManifest, { force: true });
    fs.mkdirSync(distManifest);
    const dirManifestRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(dirManifestRes.ok, false);
    fs.rmSync(path.join(projDir, 'dist'), { recursive: true, force: true });

    fs.writeFileSync(path.join(projDir, 'dist'), 'not-a-dir', 'utf8');
    const distIsFileRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(distIsFileRes.ok, false);
    fs.unlinkSync(path.join(projDir, 'dist'));

    fs.mkdirSync(path.join(projDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'dist', 'meta'), 'not-a-dir', 'utf8');
    const distMetaIsFile = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(distMetaIsFile.ok, false);
    fs.unlinkSync(path.join(projDir, 'dist', 'meta'));

    fs.writeFileSync(path.join(projDir, 'dist', 'src'), 'not-a-dir', 'utf8');
    const distSrcIsFile = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(distSrcIsFile.ok, false);
    fs.rmSync(path.join(projDir, 'dist'), { recursive: true, force: true });

    fs.mkdirSync(path.join(projDir, 'dist', 'src', 'hook.js'), { recursive: true });
    const distHookIsDir = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(distHookIsDir.ok, false);
    fs.rmSync(path.join(projDir, 'dist'), { recursive: true, force: true });

    // 6. Validator fallback handles throwing candidate cleanly and falls through to valid validator
    const throwingValidator = path.join(tmpDir, 'bad-validator.js');
    fs.writeFileSync(throwingValidator, 'throw new Error("broken validator");\n', 'utf8');
    const fallbackCheck = agAddonCli.cmdCheck(projDir, {
      manifest: 'meta/addon-manifest.json',
      validatorCandidates: [
        throwingValidator,
        path.join(ROOT, 'src', 'core', 'manifest-validator.js'),
      ],
    });
    assert.equal(fallbackCheck.ok, true);

    // 7. Source hardlink, ADS/colon paths, init/check/dev/build CLI modes, ESM AST fallback, and subprocess exit code
    assert.equal(agAddonCli.isUnsafeSdkPath('foo:ads'), true);
    const initCliRes = agAddonCli.runSdkCli(['init', path.join(tmpDir, 'cli-init-ok'), 'cli-addon']);
    assert.equal(initCliRes.ok, true);
    const checkCliRes = agAddonCli.runSdkCli(['check', '--manifest', 'meta/addon-manifest.json', projDir]);
    assert.equal(checkCliRes.ok, true);
    const dirAsFileCheck = agAddonCli.resolveContainedRelativePath(projDir, 'src', { mustExist: true, label: 'renderer' });
    assert.equal(dirAsFileCheck.ok, false);
    const esmAstRes = agAddonCli.scanUnsafeSinksAst('export const x = 1; document.body.innerHTML = x;');
    assert.equal(esmAstRes.ok, false);
    const devRes = agAddonCli.runSdkCli(['dev', '--manifest', 'meta/addon-manifest.json', projDir]);
    assert.equal(devRes.ok, true);
    assert.equal(devRes.watchReady, true);
    const buildCliRes = agAddonCli.runSdkCli(['build', '--manifest', 'meta/addon-manifest.json', projDir]);
    assert.equal(buildCliRes.ok, true);
    const subProcErr = require('child_process').spawnSync(
      process.execPath,
      [path.join(ROOT, 'packages', 'sdk', 'bin', 'ag-addon.js'), 'bogus-cmd'],
      { encoding: 'utf8' }
    );
    assert.equal(subProcErr.status, 1);

    const hlSrcRenderer = path.join(tmpDir, 'hl-src-renderer.js');
    fs.linkSync(path.join(projDir, 'src', 'renderer.js'), hlSrcRenderer);
    const hlSrcCheck = agAddonCli.cmdCheck(projDir, { manifest: 'meta/addon-manifest.json' });
    assert.equal(hlSrcCheck.ok, false);
    fs.unlinkSync(hlSrcRenderer);

    // 8. Invalid --manifest extension fails cleanly
    const badExt = agAddonCli.runSdkCli(['check', '--manifest', 'meta/bad.txt', projDir]);
    assert.equal(badExt.ok, false);
    assert.equal(badExt.reason, 'ERR_INVALID_MANIFEST_PATH');
  } finally {
    rmSafe(tmpDir);
  }
});

test('net-fetch-broker isolates throwing lease headers, DNS-phase aborts, and redirect-phase timeouts', async () => {
  const http = require('node:http');
  const EventEmitter = require('node:events');
  const srv = http.createServer((req, res) => {
    if (req.url === '/slow') {
      const t = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('late');
        }
      }, 1200);
      res.on('close', () => clearTimeout(t));
      return;
    }
    if (req.url === '/redir') {
      res.writeHead(302, { Location: '/slow' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'sid=secret' });
    res.end('ok');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const broker = createNetFetchBroker({
      namedLoopbackTargets: { svc: port },
      resolveNamedLoopbackTargets() {
        throw new Error('MAP_BOOM');
      },
      resolveLoopbackLeaseHeaders() {
        throw new Error('LEASE_BOOM');
      },
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsModule: {
        request(_opts, _cb) {
          const req = new EventEmitter();
          req.destroy = () => {};
          req.end = () => {};
          return req;
        },
      },
    });
    const binding = {
      pluginId: 'com.example.netedge',
      trustLevel: 'trusted',
      allowLoopback: true,
      localLoopback: ['svc'],
      httpsHosts: ['example.com'],
    };

    // 1. Throwing resolveLoopbackLeaseHeaders falls back cleanly without breaking request
    const res1 = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/ok`, { method: 'GET' });
    assert.equal(res1.ok, true);
    assert.equal(res1.bodyText, 'ok');
    assert.equal(res1.headers['set-cookie'], undefined);

    // 2. Abort during DNS lookup (signal aborted before lookup resolves) fails cleanly with ERR_NET_ABORTED
    let releaseDns = null;
    const dnsBroker = createNetFetchBroker({
      lookupFn: () =>
        new Promise((resolve) => {
          releaseDns = () => resolve([{ address: '93.184.216.34', family: 4 }]);
        }),
    });
    const pAbort = dnsBroker.fetchForPlugin(binding, 'https://example.com/a', { requestId: 'req-dns-abort', timeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 15));
    dnsBroker.abortRequest('req-dns-abort');
    if (releaseDns) releaseDns();
    const resDnsAbort = await pAbort;
    assert.equal(resDnsAbort.ok, false);
    assert.equal(resDnsAbort.reason, 'ERR_NET_ABORTED');

    // 3. Loopback redirect is forbidden and slow loopback hop times out cleanly with ERR_NET_TIMEOUT
    const resRedir = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/redir`, { timeoutMs: 200 });
    assert.equal(resRedir.ok, false);
    assert.equal(resRedir.reason, 'ERR_NET_LOOPBACK_REDIRECT_FORBIDDEN');
    const resTimeout = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/slow`, { timeoutMs: 300 });
    assert.equal(resTimeout.ok, false);
    assert.equal(resTimeout.reason, 'ERR_NET_TIMEOUT');
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
