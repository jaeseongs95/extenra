'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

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
  buildOverlayChrome,
} = require('../../src/runtime/renderer/ui-schema-renderer');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { buildRemoteRuntimeBundleSource, verifyAddonRendererAst } = require('../../scripts/build-remote');
const { scanPublicHygiene } = require('../../scripts/build-runtime');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

const ROOT = path.resolve(__dirname, '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function runIsolatedNodeCjs(scriptSource, payload = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = makeTempDir('extenra-t-');
    const scriptPath = path.join(tmpDir, 'run.cjs');
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf8');
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    execFile(
      process.execPath,
      [scriptPath, payloadPath],
      { encoding: 'utf8', shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        rmSafe(tmpDir);
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        try {
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch (parseErr) {
          reject(new Error(`Failed to parse isolated output: ${parseErr.message}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      }
    );
  });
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
test('js-sink-analyzer blocks callback propagation, throw/catch, ES2024/2025 builtins, overflow boundaries, and dynamic URI sinks with zero false positives', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0161', () => {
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
    ['Array >48 join on globalThis', `const a = [${Array(50).fill("''").join(',')},'eval']; globalThis[a.join('')]('alert(1)');`],
    ['Array >48 join on document.body', `const a = [${Array(50).fill("''").join(',')},'innerHTML']; document.body[a.join('')] = '<b>1</b>';`],
    ['Array >48 reduce on globalThis', `const a = [${Array(50).fill("''").join(',')},'eval']; globalThis[a.reduce((x,y)=>x+y,'')]('alert(1)');`],
    ['Array >48 join on navigator', `const a = [${Array(50).fill("''").join(',')},'serviceWorker']; Reflect.get(navigator, a.join('')).register('/sw.js');`],
    ['Object literal this getter', `const o = { a: 'inner', b: 'HTML', get k() { return this.a + this.b; } }; document.body[o.k] = '<b>1</b>';`],
    ['Object literal hoisted this getter', `const o = { get k() { return this.a + this.b; }, a: 'ev', b: 'al' }; globalThis[o.k]('alert(1)');`],
    ['TextDecoder utf-16le encoding', `const k = new TextDecoder('utf-16le').decode(new Uint8Array([101,0,118,0,97,0,108,0])); globalThis[k]('alert(1)');`],
    ['TextDecoder dynamic encoding fail-closed', `function f(enc) { const k = new TextDecoder(enc).decode(new Uint8Array([101,118,97,108])); globalThis[k]('alert(1)'); }`],
    ['For loop += accumulation eval', `const c=['e','v','a','l']; let k=''; for(let i=0;i<c.length;i++) k+=c[i]; globalThis[k]('alert(1)');`],
    ['For loop counter indexing eval', `const c=['safe','eval']; let k=''; for(let i=0;i<c.length;i++) k=c[i]; globalThis[k]('alert(1)');`],
    ['While loop += accumulation innerHTML', `const c=['inner','HTML']; let k=''; let i=0; while(i<c.length){ k+=c[i]; i++; } document.body[k]='x';`],
    ['getOwnPropertyDescriptor AsyncFunction replace callback', `Object.getOwnPropertyDescriptor(Object.getPrototypeOf(async()=>{}), 'con'+'XXXX'.replace('XXXX',()=>'structor')).value('alert(1)')();`],
    ['getOwnPropertyDescriptor AsyncFunction dynamic key', `function f(k){ return Object.getOwnPropertyDescriptor(Object.getPrototypeOf(async()=>{}), k).value('alert(1)')(); }`],
    ['getOwnPropertyDescriptor Element.prototype radix36', `Object.getOwnPropertyDescriptor(Element.prototype, (31336515).toString(36)+'HTML').set.call(el, '<b>1</b>');`],
    ['getOwnPropertyDescriptor Element.prototype dynamic key', `function f(k){ return Object.getOwnPropertyDescriptor(Element.prototype, k); }`],
    ['querySelectorAll indexed dynamic member', `function f(k){ document.querySelectorAll('div')[0][k] = 'x'; }`],
    ['getElementsByTagName indexed dynamic member', `function f(k){ document.getElementsByTagName('div')[0][k] = 'x'; }`],
    ['document.activeElement dynamic member', `function f(k){ document.activeElement[k] = 'x'; }`],
    ['document.createRange dynamic member', `function f(k){ document.createRange()[k]('<b>x</b>'); }`],
    ['new DOMParser dynamic member', `function f(k){ new DOMParser()[k]('<b>x</b>', 'text/html'); }`],
    ['createElement radix36 script tag', `document.createElement((1714492289).toString(36));`],
    ['createElement dynamic tag fail-closed', `function f(t){ return document.createElement(t); }`],
    ['setAttribute replace callback onclick', `el.setAttribute('onXXXX'.replace('XXXX',()=>'click'), 'alert(1)');`],
    ['setAttribute dynamic attr fail-closed', `function f(a){ el.setAttribute(a, 'alert(1)'); }`],
    ['location.href replace callback javascript', `location.href='javaXXXX:alert(1)'.replace('XXXX',()=>'script');`],
    ['location.href dynamic fail-closed', `function f(u){ location.href = u; }`],
    ['location.protocol BigInt radix36 javascript', `location.protocol=(1960303047177089n).toString(36);`],
    ['location.protocol dynamic fail-closed', `function f(p){ location.protocol = p; }`],
    ['URL.createObjectURL HTML Blob window.open', `const u = URL.createObjectURL(new Blob(['<script>alert(1)</script>'], { type: 'text/html' })); window.open(u);`],
    ['URL.createObjectURL HTML Blob location.href', `location.href = URL.createObjectURL(new Blob(['<script>alert(1)</script>'], { type: 'text/html' }));`],
    ['data:text/javascript setAttribute href', `el.setAttribute('href', 'data:text/javascript,alert(1)');`],
    ['data:application/javascript anchor href', `a.href = 'data:application/javascript,alert(1)';`],
  ];

  for (const [label, code] of blockedVectors) {
    const res = scanJs(code);
    assert.equal(res.ok, false, `Must block [${label}]`);
    assert.ok(res.violations.length >= 1, `Must emit violation for [${label}]`);
    const remoteRes = verifyAddonRendererAst(code, 'test-addon');
    assert.equal(remoteRes.ok, false, `verifyAddonRendererAst must block [${label}]`);
  }

  // Also verify scanPublicHygiene catches arbitrary multi-digit review round IDs (R11+, R12+, etc.)
  const sampleRoundId11 = ['R', '11', '-', 'F', '1'].join('');
  const sampleRoundId12 = ['R', '12', '-', 'BLK', '9'].join('');
  const sampleRoundId99 = ['R', '99', '-', 'SEC', '2'].join('');
  assert.equal(scanPublicHygiene(`note ${sampleRoundId11}`, 't1').length, 1);
  assert.equal(scanPublicHygiene(`note ${sampleRoundId12}`, 't2').length, 1);
  assert.equal(scanPublicHygiene(`note ${sampleRoundId99}`, 't3').length, 1);
  assert.equal(scanPublicHygiene('Clean release note v5.0.1', 't4').length, 0);

  const benignVectors = [
    ['benign DOM text and style', `const el = document.createElement('div'); el.textContent = 'hi'; el.style.color = 'red'; el.dataset.id = '1';`],
    ['benign dictionary lookup', `const map = { a: 1, b: 2 }; function get(k) { return map[k]; }`],
    ['benign large array pop', `const arr = [${Array(60).fill("'safe'").join(',')}]; const x = arr.pop(); console.log(x);`],
    ['benign https URL', `const a = document.createElement('a'); a.href = new URL('https://example.com').href; a.protocol = 'https:';`],
    ['benign loop textContent accumulation', `const items=['a','b']; let out=''; for(let i=0;i<items.length;i++) out+=items[i]; el.textContent = out;`],
    ['benign loop querySelectorAll numeric index', `const list = document.querySelectorAll('div'); for(let i=0;i<list.length;i++) list[i].textContent = 'ok';`],
    ['benign JSON Blob download href', `const u = URL.createObjectURL(new Blob(['{"a":1}'], { type: 'application/json' })); a.href = u;`],
    ['benign TextDecoder utf-8 safe property', `const k = new TextDecoder('utf-8').decode(new Uint8Array([105,100])); el[k] = '1';`],
  ];
  for (const [label, code] of benignVectors) {
    const res = scanJs(code);
    assert.equal(res.ok, true, `False positive on [${label}]: ${JSON.stringify(res.violations)}`);
    assert.deepEqual(res.violations, []);
  }
}));

// ============================================================================
// 2. Shared-Realm (World 998) Live VM Primordial Immunity on Built Kernel Bundle
// ============================================================================
test('rebuilt dist/runtime/renderer/kernel-bundle.cjs resists post-boot prototype and global tampering across all shared-realm modules', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0162', async () => {
  const kernelBundlePath = path.join(ROOT, 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
  const result = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
const origSetTimeout = globalThis.setTimeout;
const origSetInterval = globalThis.setInterval;
const origClearInterval = globalThis.clearInterval;
const origPromiseResolve = Promise.resolve.bind(Promise);
const mkBridgeVal = (obj) => origPromiseResolve(Object.assign(Object.create(null), obj));
const keepAlive = origSetInterval(() => {}, 1000);
globalThis.setTimeout = (fn, ms) => { const t = origSetTimeout(fn, ms); if (t && t.unref) t.unref(); return t; };
globalThis.setInterval = (fn, ms) => { const t = origSetInterval(fn, ms); if (t && t.unref) t.unref(); return t; };
const outerHostBridge = {
  docGenId: 1,
  profileId: 'test-profile',
  saveSettings: () => mkBridgeVal({ ok: true }),
  ping: () => mkBridgeVal({ ok: true }),
  getHostAdminState: () => mkBridgeVal({
    ok: true,
    host: { version: '5.0.1', buildSha8: 'abcd1234' },
    summary: { totalCount: 1, desktopActiveCount: 1, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    addons: [],
  }),
  getUpdateStatus: () => mkBridgeVal({ ok: true, host: Object.freeze(Object.assign(Object.create(null), { currentVersion: '5.0.1', updateAvailable: false })) }),
  getPluginUpdateStatus: () => mkBridgeVal({ ok: true, host: Object.freeze(Object.assign(Object.create(null), { currentVersion: '5.0.1', updateAvailable: false })) }),
  netFetch: () => mkBridgeVal({ ok: true, status: 200, headers: Object.create(null), bodyText: '{}' }),
  setPortalClaim: () => ({ ok: true }),
  reportError: () => {},
};
const kMod = require(payload.kernelBundlePath);
(async () => {
      const _origPush = Array.prototype.push;
      const _origIndexOf = Array.prototype.indexOf;
      const _origHasOwn = Object.hasOwn;
      const _origStr = String;
      const _origUpper = Function.prototype.call.bind(String.prototype.toUpperCase);
      const _startsWith = Function.prototype.call.bind(String.prototype.startsWith);
      const _endsWith = Function.prototype.call.bind(String.prototype.endsWith);
      const _slice = Function.prototype.call.bind(String.prototype.slice);
      const _idxOf = Function.prototype.call.bind(String.prototype.indexOf);
      const _split = Function.prototype.call.bind(String.prototype.split);
      const _trim = Function.prototype.call.bind(String.prototype.trim);
      const _lower = Function.prototype.call.bind(String.prototype.toLowerCase);
      const makeEl = (tag) => {
        const attrs = Object.create(null);
        const listeners = Object.create(null);
        const children = [];
        const removeChildAt = (arr, idx) => {
          for (let j = idx; j < arr.length - 1; j += 1) arr[j] = arr[j + 1];
          arr.length -= 1;
        };
        const el = {
          nodeType: 1,
          tagName: _origUpper(_origStr(tag || 'div')),
          children,
          childNodes: children,
          parentElement: null,
          parentNode: null,
          isConnected: true,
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
          insertBefore(c, ref) {
            c.parentElement = el;
            c.parentNode = el;
            const i = _origIndexOf.call(children, ref);
            if (i >= 0) {
              for (let j = children.length; j > i; j -= 1) children[j] = children[j - 1];
              children[i] = c;
            } else {
              _origPush.call(children, c);
            }
            return c;
          },
          removeChild(c) { const i = _origIndexOf.call(children, c); if (i >= 0) removeChildAt(children, i); c.parentElement = null; c.parentNode = null; return c; },
          remove() { if (el.parentElement) el.parentElement.removeChild(el); },
          replaceChildren(...nodes) { children.length = 0; for (let i = 0; i < nodes.length; i += 1) el.appendChild(nodes[i]); },
          addEventListener(t, fn) { if (!_origHasOwn(listeners, t)) listeners[t] = []; _origPush.call(listeners[t], fn); },
          removeEventListener(t, fn) { const l = listeners[t]; if (l) { const i = _origIndexOf.call(l, fn); if (i >= 0) removeChildAt(l, i); } },
          dispatchEvent(ev) { const l = listeners[ev.type] || []; for (let i = 0; i < l.length; i += 1) l[i](ev); return true; },
          click() { el.dispatchEvent({ type: 'click', isTrusted: true, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} }); },
          focus() {},
          showModal() { el.open = true; },
          close() { el.open = false; },
          attachShadow(opts) { const sr = makeEl('#shadow'); sr.mode = (opts && opts.mode) || 'open'; sr.host = el; el._shadow = sr; if (sr.mode === 'open') el.shadowRoot = sr; return sr; },
          querySelectorAll(sel) {
            const out = [];
            const rawParts = _split(_origStr(sel), ',');
            const matchesOne = (c, part) => {
              const p = _trim(part);
              if (!p) return false;
              if (_startsWith(p, '[') && _endsWith(p, ']')) {
                const inner = _slice(p, 1, -1);
                const eq = _idxOf(inner, '=');
                if (eq === -1) return c.hasAttribute(inner);
                const k = _slice(inner, 0, eq);
                let v = _slice(inner, eq + 1);
                if (v.length >= 2 && (v[0] === '"' || v[0] === "'")) v = _slice(v, 1, -1);
                return c.getAttribute(k) === v;
              }
              return _lower(c.tagName || '') === _lower(p);
            };
            const walk = (n) => {
              for (let ci = 0; ci < n.children.length; ci += 1) {
                const c = n.children[ci];
                for (let pi = 0; pi < rawParts.length; pi += 1) {
                  if (matchesOne(c, rawParts[pi])) {
                    _origPush.call(out, c);
                    break;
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
      const _bootSetTimeout = setTimeout;
      const _bootClearTimeout = clearTimeout;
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
        requestAnimationFrame: (fn) => _bootSetTimeout(fn, 0),
        cancelAnimationFrame: (id) => _bootClearTimeout(id),
      };

      let timerHijacked = false;
      let exfilCount = 0;
      let copyHijacked = false;
      let thenHijacked = false;
      let abortForged = false;

      const hostToken = 'host-tok-vm-0123456789abcdef';
      // Pre-mount a Settings modal DOM so host-settings-ui activates during kernel.boot()
      const modalEl = doc.createElement('div');
      const asideEl = doc.createElement('aside');
      const navEl = doc.createElement('div');
      const gBtn = doc.createElement('button');
      gBtn.textContent = 'General';
      const aBtn = doc.createElement('button');
      aBtn.textContent = 'Account';
      navEl.appendChild(aBtn);
      navEl.appendChild(gBtn);
      asideEl.appendChild(navEl);
      const mainEl = doc.createElement('main');
      mainEl.appendChild(doc.createElement('div'));
      modalEl.appendChild(asideEl);
      modalEl.appendChild(mainEl);
      modalEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
      asideEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
      navEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
      mainEl.getBoundingClientRect = () => ({ left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 });
      doc.body.appendChild(modalEl);

      const kernel = kMod.createRendererKernel(doc, win);
      const bootRes = kernel.boot({
        docGenId: 1,
        hostToken,
        hostVersion: '5.0.1',
        hostProfileId: 'test-profile',
        surface: 'desktop',
        settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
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
          ui: { toasts: true, statusItems: true, settingsPage: true, modals: true, overlays: true, sectionActions: true },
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
      let speciesPoisonHits = 0;
      let arrayPushLeakedNodes = 0;
      let regexReplacePoisonHits = 0;
      Array.prototype.push = function poisonedPush(...args) {
        for (let i = 0; i < args.length; i += 1) {
          if (args[i] && typeof args[i] === 'object' && args[i].nodeType === 1) {
            arrayPushLeakedNodes += 1;
          }
        }
        return _origPush.apply(this, args);
      };
      Object.defineProperty(Array, Symbol.species, {
        configurable: true,
        get() {
          speciesPoisonHits += 1;
          throw new Error('ARRAY_SPECIES_POISON');
        },
      });
      RegExp.prototype[Symbol.replace] = function poisonedReplace() {
        regexReplacePoisonHits += 1;
        return 'REGEX_HIJACKED';
      };
      RegExp.prototype[Symbol.split] = function poisonedSplit() {
        regexReplacePoisonHits += 1;
        return ['REGEX_HIJACKED'];
      };
      RegExp.prototype.exec = () => null;
      Number.isInteger = () => false;
      Number.isFinite = () => false;
      Math.max = () => 99999;
      Math.min = () => -99999;
      Math.round = () => 0;
      Math.floor = () => 0;
      Math.ceil = () => 0;
      Math.abs = () => 0;
      String.prototype.ok = true;
      String.prototype.text = 'POISONED_SIGNATURE';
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
      // Read actual rendered DOM .ag-toast[data-variant] inside toast shadow root (not toastHandle.variant)
      const findToastVariant = (root) => {
        if (!root) return null;
        if (typeof root.getAttribute === 'function' && root.getAttribute('data-variant')) {
          return root.getAttribute('data-variant');
        }
        if (root._shadow) {
          const v = findToastVariant(root._shadow);
          if (v) return v;
        }
        const kids = root.children || [];
        for (let i = 0; i < kids.length; i += 1) {
          const v = findToastVariant(kids[i]);
          if (v) return v;
        }
        return null;
      };
      const toastDomVariant = findToastVariant(doc.body);

      // Verify host-settings-ui click & render under tampering (zero Closed ShadowRoot DOM leaks via Array.prototype.push)
      let addonNavBtn = null;
      for (let i = 0; i < navEl.children.length; i += 1) {
        if (navEl.children[i].textContent && navEl.children[i].textContent !== 'Account' && navEl.children[i].textContent !== 'General') {
          addonNavBtn = navEl.children[i];
          break;
        }
      }
      const hsStarted = Boolean(addonNavBtn);
      if (addonNavBtn) {
        addonNavBtn.click();
      }

      // Verify theme-i18n interpolation resists RegExp.prototype[Symbol.replace]/exec tampering
      const interpolated = ctxV3.i18n.t('{{count}} items', { en: '{{count}} items', ko: '{{count}}개' }, { count: 7 });

      // Verify placement-engine + ui-schema-renderer via ctxV3.ui.openPopup under Math.*/Number.isFinite/String.prototype.ok/text tampering
      const anchorEl = doc.createElement('button');
      anchorEl.getBoundingClientRect = () => ({ top: 100, left: 100, right: 200, bottom: 130, width: 100, height: 30 });
      doc.body.appendChild(anchorEl);
      const schemaTree = {
        type: 'stack',
        children: [
          {
            id: 'tgrp',
            type: 'tabs',
            field: 'tab',
            options: [
              { value: 'a', label: 'A' },
              { value: 'b', label: 'B' },
            ],
          },
          { id: 'lbl', type: 'text', text: 'Before' },
        ],
      };
      const popupHandle = ctxV3.ui.openPopup({
        id: 'pop1',
        title: 'Popup',
        anchor: anchorEl,
        preferredSide: 'bottom',
        tree: schemaTree,
        state: { tab: 'a' },
      });
      const findPopupHost = (root) => {
        const kids = root.children || [];
        for (let i = kids.length - 1; i >= 0; i -= 1) {
          if (kids[i] && kids[i]._shadow && kids[i].getAttribute && kids[i].getAttribute('data-addon-host-v3-overlay')) {
            return kids[i];
          }
        }
        return null;
      };
      const popupHostEl = findPopupHost(doc.body);
      const placedLeft = popupHostEl && popupHostEl.style ? Number.parseFloat(popupHostEl.style.left || '0') : -1;
      const placedTop = popupHostEl && popupHostEl.style ? Number.parseFloat(popupHostEl.style.top || '0') : -1;
      const firstTabBefore = popupHostEl && popupHostEl._shadow ? popupHostEl._shadow.querySelectorAll('[role="tab"]')[0] : null;
      popupHandle.update(
        {
          type: 'stack',
          children: [
            schemaTree.children[0],
            { id: 'lbl', type: 'text', text: 'After' },
          ],
        },
        { tab: 'b' }
      );
      const tabsAfter = popupHostEl && popupHostEl._shadow ? popupHostEl._shadow.querySelectorAll('[role="tab"]') : [];
      const schemaTabPreserved = Boolean(firstTabBefore && tabsAfter[0] === firstTabBefore);
      const schemaTabSelectedAfter = tabsAfter[1] ? tabsAfter[1].getAttribute('aria-selected') : null;
      popupHandle.close();

      const sbReady = await ctxV3.services.whenReady('nonexistent.svc', { timeoutMs: 10 });
      const fetchRes = await ctxV3.net.fetch('https://example.com/data', { timeoutMs: 25 });
      const updRes = await ctxV3.updates.getStatus();
      const resolvedHost = await Promise.resolve(updRes && updRes.host);
      const pages = kernel.listSettingsPages(hostToken);
      const items = kernel.listStatusItems(hostToken);
      const actions = kernel.listSectionActions(hostToken);
      toastHandle.dismiss();
      kernel.disposePlugin('victim.addon', hostToken);
      if (typeof kernel.dispose === 'function') kernel.dispose(hostToken);

      // Restore Object.prototype.then & String.prototype before returning the plain test summary object
      delete Object.prototype.then;
      delete String.prototype.ok;
      delete String.prototype.text;

      return {
        exfilCount,
        copyHijacked,
        timerHijacked,
        abortForged,
        thenHijacked,
        speciesPoisonHits,
        arrayPushLeakedNodes,
        regexReplacePoisonHits,
        toastDomVariant,
        toastHasId: Boolean(toastHandle && typeof toastHandle.id === 'string'),
        hsStarted,
        interpolated,
        placedLeft,
        placedTop,
        schemaTabPreserved,
        schemaTabSelectedAfter,
        sbReady,
        fetchOk: Boolean(fetchRes && fetchRes.ok),
        hostVersion: resolvedHost && resolvedHost.currentVersion,
        pageCount: pages.length,
        itemCount: items.length,
        actionCount: actions.length,
      };
})().then(
  (res) => { origClearInterval(keepAlive); writeOut(origJsonStringify(res) + '\\n'); },
  (err) => { origClearInterval(keepAlive); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { kernelBundlePath }
  );

  assert.equal(result.exfilCount, 0, 'JSON.stringify pollution must not intercept renderer');
  assert.equal(result.copyHijacked, false, 'navigator.clipboard pollution must not hijack copy');
  assert.equal(result.timerHijacked, false, 'globalThis.setTimeout/clearTimeout pollution must not hijack timers');
  assert.equal(result.abortForged, false, 'AbortController pollution must not forge signals');
  assert.equal(result.thenHijacked, false, 'Object.prototype.then pollution must not hijack host responses');
  assert.equal(result.speciesPoisonHits, 0, 'Array[Symbol.species] must not be consulted by shared-realm modules');
  assert.equal(result.arrayPushLeakedNodes, 0, 'Array.prototype.push must not leak host-settings-ui DOM nodes');
  assert.equal(result.regexReplacePoisonHits, 0, 'RegExp[Symbol.replace]/[Symbol.split] must not be triggered');
  assert.equal(result.toastHasId, true);
  assert.equal(result.toastDomVariant, 'info', 'Rendered .ag-toast[data-variant] must clamp invalid constructor variant to info');
  assert.equal(result.hsStarted, true, 'host-settings-ui must start cleanly under tampering');
  assert.equal(result.interpolated, '7 items', 'theme-i18n interpolation must resist RegExp[Symbol.replace] tampering');
  assert.ok(result.placedLeft >= 0 && result.placedLeft < 1280, `placement-engine left must resist Math tampering, got ${result.placedLeft}`);
  assert.ok(result.placedTop >= 0 && result.placedTop < 800, `placement-engine top must resist Math tampering, got ${result.placedTop}`);
  assert.equal(result.schemaTabPreserved, true, 'ui-schema-renderer must preserve tab DOM nodes across update under String.prototype.ok/text tampering');
  assert.equal(result.schemaTabSelectedAfter, 'true');
  assert.equal(result.fetchOk, true);
  assert.equal(result.hostVersion, '5.0.1');
  assert.equal(result.pageCount, 1);
  assert.equal(result.itemCount, 1);
  assert.equal(result.actionCount, 1);
}));

test('Remote Web runtime bundle resists post-boot Array/Map/Set/String/Promise tampering and preserves drawer addon counts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0163', async () => {
  const remoteBundleSrc = buildRemoteRuntimeBundleSource();
  const kernelBundlePath = path.join(ROOT, 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
  const bundleDir = makeTempDir('extenra-t-');
  let result;
  try {
    const remoteBundlePath = path.join(bundleDir, 'remote-runtime-bundle.cjs');
    fs.writeFileSync(remoteBundlePath, remoteBundleSrc, 'utf8');
    result = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromThen = Promise.prototype.then;
const origJsonStringify = JSON.stringify;
const origArrayPush = Array.prototype.push;
const writeOut = process.stdout.write.bind(process.stdout);
const origSetTimeout = globalThis.setTimeout;
const origSetInterval = globalThis.setInterval;
globalThis.setTimeout = (fn, ms) => { const t = origSetTimeout(fn, ms); if (t && t.unref) t.unref(); return t; };
globalThis.setInterval = (fn, ms) => { const t = origSetInterval(fn, ms); if (t && t.unref) t.unref(); return t; };
globalThis.window = globalThis;
const __kernelExports = require(payload.kernelBundlePath);
const __remoteHostExports = require(payload.remoteBundlePath);
const profile = payload.profile;
if (!__remoteHostExports || typeof __remoteHostExports.bootRemoteWebHost !== 'function') {
  throw new Error('MISSING_BOOT_REMOTE_WEB_HOST');
}
const _run = (async () => {
      const _bootSetTimeout = setTimeout;
      const _bootClearTimeout = clearTimeout;
      const _origPush = Array.prototype.push;
      const _origIndexOf = Array.prototype.indexOf;
      const _origSplice = Array.prototype.splice;
      const _origHasOwn = Object.hasOwn;
      const _origStr = String;
      const _origUpper = Function.prototype.call.bind(String.prototype.toUpperCase);
      const makeEl = (tag) => {
        const attrs = Object.create(null);
        const listeners = Object.create(null);
        const children = [];
        const el = {
          nodeType: 1,
          tagName: _origUpper(_origStr(tag || 'div')),
          children,
          childNodes: children,
          parentElement: null,
          parentNode: null,
          isConnected: true,
          style: {
            setProperty(k, v) { this[k] = v; },
            removeProperty(k) { delete this[k]; },
          },
          textContent: '',
          value: '',
          disabled: false,
          hidden: false,
          get id() { return attrs.id || ''; },
          set id(v) { attrs.id = _origStr(v); },
          setAttribute(k, v) { attrs[_origStr(k)] = _origStr(v); },
          getAttribute(k) { const key = _origStr(k); return _origHasOwn(attrs, key) ? attrs[key] : null; },
          hasAttribute(k) { return _origHasOwn(attrs, _origStr(k)); },
          removeAttribute(k) { delete attrs[_origStr(k)]; },
          appendChild(c) { c.parentElement = el; c.parentNode = el; _origPush.call(children, c); return c; },
          insertBefore(c, ref) { c.parentElement = el; c.parentNode = el; const i = _origIndexOf.call(children, ref); if (i >= 0) _origSplice.call(children, i, 0, c); else _origPush.call(children, c); return c; },
          removeChild(c) { const i = _origIndexOf.call(children, c); if (i >= 0) _origSplice.call(children, i, 1); c.parentElement = null; c.parentNode = null; return c; },
          addEventListener(t, fn) { if (!_origHasOwn(listeners, t)) listeners[t] = []; _origPush.call(listeners[t], fn); },
          removeEventListener() {},
          attachShadow(opts) { const sr = makeEl('#shadow'); sr.mode = (opts && opts.mode) || 'open'; sr.host = el; el._shadow = sr; if (sr.mode === 'open') el.shadowRoot = sr; return sr; },
          getBoundingClientRect() { return { top: 0, left: 0, right: 200, bottom: 40, width: 200, height: 40 }; },
          querySelector() { return null; },
          querySelectorAll() { return []; },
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
        createTextNode: (t) => ({ nodeType: 3, textContent: _origStr(t) }),
        getElementById(id) {
          const walk = (n) => {
            if (n.getAttribute && n.getAttribute('id') === id) return n;
            for (let i = 0; i < (n.children || []).length; i += 1) {
              const found = walk(n.children[i]);
              if (found) return found;
            }
            return null;
          };
          return walk(documentElement);
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener() {},
        removeEventListener() {},
      };
      const win = {
        document: doc,
        location: { origin: profile.allowedOrigins[0], href: profile.allowedOrigins[0] + '/' },
        navigator: { language: 'en-US' },
        crypto,
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener() {},
        removeEventListener() {},
        setTimeout: _bootSetTimeout,
        clearTimeout: _bootClearTimeout,
      };
      const kernel = __kernelExports.createRendererKernel(doc, win);
      const bootRes = await __remoteHostExports.bootRemoteWebHost({
        doc,
        win,
        profile,
        kernel,
        drawerShadowMode: 'open',
        packedAddons: [
          {
            pluginMeta: { schemaVersion: 4, pluginId: 'addon-alpha', displayName: 'Alpha', version: '1.0.0', trustLevel: 'restricted' },
            entryKey: 'index.js',
            registerModules(defineJs) {
              defineJs('index.js', function (module) {
                module.exports = function () {};
              });
            },
          },
          {
            pluginMeta: { schemaVersion: 4, pluginId: 'addon-beta', displayName: 'Beta', version: '1.0.0', trustLevel: 'restricted' },
            entryKey: 'index.js',
            registerModules(defineJs) {
              defineJs('index.js', function (module) {
                module.exports = function () {};
              });
            },
          },
        ],
      });
      if (!bootRes || !bootRes.ok || !bootRes.controller) throw new Error('REMOTE_BOOT_FAILED');

      let arrayFilterHits = 0;
      let arrayPushHits = 0;
      let arrayIsArrayHits = 0;
      Array.prototype.filter = () => { arrayFilterHits += 1; return []; };
      Array.prototype.push = () => { arrayPushHits += 1; return 0; };
      Array.isArray = () => { arrayIsArrayHits += 1; return false; };
      Map.prototype.get = () => undefined;
      Set.prototype.has = () => false;
      String.prototype.trim = () => '';
      Promise.prototype.then = () => { throw new Error('PROMISE_THEN_HIJACK'); };

      bootRes.controller.drawerUi.render();
      const states = bootRes.controller.getAddonStates();

      const findBadge = (n) => {
        if (!n) return null;
        if (typeof n.getAttribute === 'function' && n.getAttribute('data-rah-count-badge') !== null) return n.textContent;
        const kids = n.children || [];
        for (let i = 0; i < kids.length; i += 1) {
          const found = findBadge(kids[i]);
          if (found !== null) return found;
        }
        return null;
      };
      const badgeText = findBadge(bootRes.controller.drawerUi.shadowRoot);
      bootRes.controller.dispose();

      return {
        badgeText,
        stateCount: states.length,
        arrayFilterHits,
        arrayPushHits,
        arrayIsArrayHits,
      };
})();
origPromThen.call(
  _run,
  (res) => writeOut(origJsonStringify(res) + '\\n'),
  (err) => {
    Array.prototype.push = origArrayPush;
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
    process.exit(1);
  }
);
`,
      { kernelBundlePath, remoteBundlePath, profile: ANTIGRAVITY_REMOTE_WEB_PROFILE }
    );
  } finally {
    rmSafe(bundleDir);
  }

  assert.equal(result.badgeText, '2/2', 'Remote drawer badge must remain 2/2 under Array.prototype.filter tampering');
  assert.equal(result.stateCount, 2);
  assert.equal(result.arrayFilterHits, 0, 'Remote Web runtime must not call uncaptured Array.prototype.filter');
  assert.equal(result.arrayPushHits, 0, 'Remote Web runtime must not call uncaptured Array.prototype.push');
  assert.equal(result.arrayIsArrayHits, 0, 'Remote Web runtime must not call uncaptured Array.isArray');
}));

// ============================================================================
// 3. Renderer Layout Performance (Zero Thrashing) & UI/UX Accessibility
// ============================================================================
test('host-settings-ui batches getComputedStyle reads before inline style writes (zero layout thrashing)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0164', async () => {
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
}));

test('status-item-registry, ui-schema-renderer, and toast-manager enforce Korean aria-label, tablist keyboard navigation, and destructive focus safety', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0165', async () => {
  const th = createTestHost({ surface: 'desktop', hostVersion: '5.0.1', locale: 'ko' });
  const { doc, win } = th;
  let focusedEl = null;
  const shadowMap = new WeakMap();
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = () => {
      focusedEl = el;
    };
    if (typeof el.attachShadow === 'function') {
      const origAttachShadow = el.attachShadow.bind(el);
      el.attachShadow = (init) => {
        const sr = origAttachShadow(init);
        if (sr) shadowMap.set(el, sr);
        return sr;
      };
    }
    return el;
  };
  win.navigator = { ...(win.navigator || {}), language: 'ko-KR' };

  const collectAria = (n, out = []) => {
    if (!n) return out;
    if (typeof n.getAttribute === 'function' && n.getAttribute('aria-label')) out.push(n.getAttribute('aria-label'));
    for (const c of n.childNodes || n.children || []) collectAria(c, out);
    const sr = n.shadowRoot || n._shadow || shadowMap.get(n);
    if (sr) collectAria(sr, out);
    return out;
  };

  // 1. status-item-registry localized Korean aria-label & live locale switch update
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
  themeKo.setLocale('en');
  const statusAriasAfterEn = collectAria(doc.body);
  assert.ok(
    statusAriasAfterEn.includes('Addon Status Items'),
    `Expected fallback statusbar aria-label to switch to English on locale change, got: ${JSON.stringify(statusAriasAfterEn)}`
  );
  themeKo.setLocale('ko');
  statusReg.dispose();

  // 2. ui-schema-renderer Korean aria-label (progress/close/locale switch), WAI-ARIA roving tabindex,
  //    ArrowRight/ArrowLeft/Home/End, and controlled update() preserving tab DOM node identity & focus
  const locSwitch = createHeaderLocaleSwitch(doc, themeKo);
  assert.ok(locSwitch && locSwitch.element);
  const locAria = locSwitch.element.getAttribute('aria-label');
  assert.ok(locAria && /[가-힣]/.test(locAria), `Expected Korean aria-label on locale switch, got: ${String(locAria)}`);
  assert.notEqual(locAria, 'Language');
  locSwitch.dispose();

  const tabHost = doc.createElement('div');
  doc.body.appendChild(tabHost);
  const tabChanges = [];
  const tabsTree = {
    type: 'stack',
    children: [
      {
        id: 'tabs1',
        type: 'tabs',
        field: 'activeTab',
        options: [
          { value: 't1', label: 'Tab 1' },
          { value: 't2', label: 'Tab 2' },
          { value: 't3', label: 'Tab 3' },
        ],
      },
      {
        type: 'progress',
        value: 40,
        max: 100,
      },
    ],
  };
  const chromeHost = doc.createElement('div');
  const chromeShadow = chromeHost.attachShadow({ mode: 'open' });
  const chrome = buildOverlayChrome(doc, chromeShadow, {
    title: '설정',
    displayName: 'Demo',
    closable: true,
    onClose: () => {},
    themeAndI18n: themeKo,
  });
  const chromeAriasKo = collectAria(chromeShadow);
  assert.ok(chromeAriasKo.includes('닫기'), `Expected localized Korean Close aria-label, got: ${JSON.stringify(chromeAriasKo)}`);
  themeKo.setLocale('en');
  assert.ok(collectAria(chromeShadow).includes('Close'), 'Expected Close aria-label to update on locale switch to en');
  themeKo.setLocale('ko');
  chrome.disposeChrome();

  const ctrl = createSchemaUiController(doc, tabHost, {
    themeAndI18n: themeKo,
    tree: tabsTree,
    state: { activeTab: 't1' },
    onChange: (ev) => tabChanges.push(ev),
  });
  const schemaArias = collectAria(tabHost);
  assert.ok(schemaArias.includes('진행률'), `Expected localized Korean Progress aria-label, got: ${JSON.stringify(schemaArias)}`);

  const tabs = tabHost.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 3);
  // Initial roving tabindex (selected tab = '0', unselected tabs = '-1')
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  assert.equal(tabs[0].getAttribute('tabindex'), '0');
  assert.equal(tabs[1].getAttribute('tabindex'), '-1');
  assert.equal(tabs[2].getAttribute('tabindex'), '-1');

  tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowRight', isTrusted: true, preventDefault() {} });
  assert.ok(focusedEl === tabs[1], 'ArrowRight must focus next tab');
  assert.equal(tabs[1].getAttribute('tabindex'), '0', 'Focused active tab must have tabindex=0');
  assert.equal(tabs[0].getAttribute('tabindex'), '-1', 'Previous tab must revert to tabindex=-1');

  // Controlled update() with identical options must patch in place without destroying tab DOM nodes (kills safeSignature->null M5)
  const tab1RefBeforeUpdate = tabs[1];
  ctrl.update(tabsTree, { activeTab: 't2' });
  const tabsAfterUpdate = tabHost.querySelectorAll('[role="tab"]');
  assert.ok(tabsAfterUpdate[1] === tab1RefBeforeUpdate, 'Controlled update() must preserve tab button DOM node identity and focus');
  assert.equal(tabsAfterUpdate[1].getAttribute('aria-selected'), 'true');
  assert.equal(tabsAfterUpdate[1].getAttribute('tabindex'), '0');
  assert.equal(tabsAfterUpdate[0].getAttribute('tabindex'), '-1');

  tabsAfterUpdate[1].dispatchEvent({ type: 'keydown', key: 'End', isTrusted: true, preventDefault() {} });
  assert.ok(focusedEl === tabsAfterUpdate[2], 'End must focus last tab');
  tabsAfterUpdate[2].dispatchEvent({ type: 'keydown', key: 'Home', isTrusted: true, preventDefault() {} });
  assert.ok(focusedEl === tabsAfterUpdate[0], 'Home must focus first tab');
  tabsAfterUpdate[0].dispatchEvent({ type: 'keydown', key: 'ArrowLeft', isTrusted: true, preventDefault() {} });
  assert.ok(focusedEl === tabsAfterUpdate[2], 'ArrowLeft from first tab must wrap to last tab');
  assert.ok(tabChanges.length >= 4);

  // 3. toast-manager destructive confirm dialog focuses cancelBtn first (both destructive: true and variant: 'danger')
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

  const tmDanger = createToastAndDialogManager(doc, win, { themeAndI18n: themeKo });
  focusedEl = null;
  const dangerConfirmPromise = tmDanger.confirm(
    { pluginId: 'p.ko' },
    {
      title: 'Remove',
      message: 'Remove item?',
      confirmLabel: 'REMOVE',
      cancelLabel: 'KEEP_SAFE',
      variant: 'danger',
    }
  );
  assert.ok(focusedEl, 'Expected initial focus on variant=danger confirm dialog');
  assert.equal(focusedEl.textContent, 'KEEP_SAFE', 'variant=danger confirm dialog must focus cancel button initially');
  tmDanger.dispose();
  assert.equal(await dangerConfirmPromise, false);
  themeKo.dispose();
}));

// ============================================================================
// 4. Dangling Junction Fail-Closed, 64-bit NTFS BigInt Inode, and TOCTOU
// ============================================================================
test('dangling junctions fail closed across addon-collector, preload-registrar, and bin/addon-host.js', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0166', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0192'], async (t) => {
  const tmpDir = makeTempDir('extenra-dangling-junc-');
  try {
    const missingTarget = path.join(tmpDir, 'nonexistent-target-dir');
    const danglingDir = path.join(tmpDir, 'dangling-link');
    let created = false;
    let createErr = null;
    try {
      fs.symlinkSync(missingTarget, danglingDir, process.platform === 'win32' ? 'junction' : 'dir');
      created = true;
    } catch (err) {
      createErr = err;
    }

    await t.test('real dangling junction/symlink is rejected without existsSync fail-open', (sub) => {
      if (!created) {
        if (createErr && (createErr.code === 'EPERM' || createErr.code === 'EACCES')) {
          sub.skip(`OS denied dangling junction/symlink creation (${createErr.code})`);
          return;
        }
        throw createErr || new Error('Failed to create test dangling junction/symlink');
      }

      // 1. addon-collector: configPath inside dangling junction must fail closed (0 active addons)
      const addonsDir = path.join(tmpDir, 'addons.d');
      const plugDir = path.join(tmpDir, 'plugins', 'demo');
      fs.mkdirSync(addonsDir, { recursive: true });
      fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = function activate() {};\n', 'utf8');
      fs.writeFileSync(
        path.join(addonsDir, 'demo.json'),
        JSON.stringify({
          schemaVersion: 4,
          pluginId: 'demo',
          displayName: 'Demo',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          isolation: { noTranslate: true, i18nSelfManaged: false },
        }),
        'utf8'
      );
      const collected = collectRemoteWebAddons({
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        addonsDir,
        pluginsRootDir: path.join(tmpDir, 'plugins'),
        configJsonPath: path.join(danglingDir, 'addon-config.json'),
      });
      assert.equal(collected.addons.length, 0, 'Dangling configJsonPath must fail closed');
      assert.equal(collected.rejected.length, 0, 'Addon entry must be valid so configJsonPath gate is what blocks it');
      assert.equal(collected.disabled.length, 1, 'Dangling configJsonPath must disable addon instead of defaulting enabled');
      assert.equal(collected.disabled[0].pluginId, 'demo');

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
}));

test('64-bit NTFS BigInt inode comparison rejects float64-colliding inode swaps across fs-safety, config-bridge, settings-bridge, and fs-lock-atomic', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0167', async () => {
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
    let lstatBigIntHits = 0;
    let fstatBigIntHits = 0;
    const swapFsSync = {
      ...fs,
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(filePath)) {
          if (opts && opts.bigint) {
            lstatBigIntHits += 1;
            return makeBigIntStat(INO_A);
          }
          return fs.lstatSync(p);
        }
        return fs.lstatSync(p, opts);
      },
      fstatSync(fd, opts) {
        if (opts && opts.bigint) {
          fstatBigIntHits += 1;
          return makeBigIntStat(INO_B);
        }
        return fs.fstatSync(fd);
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
    const prevLstatHits = lstatBigIntHits;
    const prevFstatHits = fstatBigIntHits;
    const sbRes = readSettingsFileSnapshot(
      tmpDir,
      { fileName: 'data.json', maxBytes: 4096 },
      { fsImpl: swapFsSync }
    );
    assert.ok(lstatBigIntHits > prevLstatHits, 'settings-bridge must invoke lstatSync with { bigint: true }');
    assert.ok(fstatBigIntHits > prevFstatHits, 'settings-bridge must invoke fstatSync with { bigint: true }');
    assert.equal(sbRes.status, 'error');
    assert.equal(sbRes.reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');

    // 5. config-bridge writeFileScopeSnapshot advisory lock uses BigInt fstat identity
    const writeOk = writeFileScopeSnapshot('s1', { path: filePath }, 4096, '{"updated":1}');
    assert.equal(writeOk.ok, true);

    // 6. fs-lock-atomic records BigInt dir & owner identities, survives clean heartbeat, and refuses tampered owner/dir replacement
    const lockPath = path.join(tmpDir, 'atomic.lock');
    const acquired = acquireExclusiveLockDetailed(lockPath, 2000);
    assert.equal(acquired.ok, true);
    await new Promise((r) => setTimeout(r, 40));
    releaseExclusiveLock(lockPath, acquired.token);
    assert.equal(fs.existsSync(lockPath), false);

    // Tampered owner.json replacement (new inode) & corrupt JSON must not delete foreign lock dir
    const lockPath2 = path.join(tmpDir, 'atomic-tamper-owner.lock');
    const acq2 = acquireExclusiveLockDetailed(lockPath2, 2000);
    assert.equal(acq2.ok, true);
    const owner2 = path.join(lockPath2, 'owner.json');
    fs.unlinkSync(owner2);
    fs.writeFileSync(owner2, '{corrupt', 'utf8');
    releaseExclusiveLock(lockPath2, acq2.token);
    assert.equal(fs.existsSync(lockPath2), true, 'Tampered corrupt owner lock directory must be preserved on release');
    fs.rmSync(lockPath2, { recursive: true, force: true });

    // Replaced lock directory (new dir inode, SAME owner.json inode & token via rename) must be preserved by dir identity check
    const lockPath3 = path.join(tmpDir, 'atomic-tamper-dir.lock');
    const acq3 = acquireExclusiveLockDetailed(lockPath3, 2000);
    assert.equal(acq3.ok, true);
    // Create replacement directory BEFORE removing old lockPath3 so ext4/APFS/NTFS cannot reuse the freed dir inode.
    const newLockTmp = path.join(tmpDir, 'atomic-tamper-dir-replacement.lock');
    fs.mkdirSync(newLockTmp);
    fs.renameSync(path.join(lockPath3, 'owner.json'), path.join(newLockTmp, 'owner.json'));
    fs.rmdirSync(lockPath3);
    fs.renameSync(newLockTmp, lockPath3);
    releaseExclusiveLock(lockPath3, acq3.token);
    assert.equal(fs.existsSync(lockPath3), true, 'Replaced lock directory with new dir inode must NOT be deleted');
    assert.equal(
      fs.existsSync(path.join(lockPath3, 'owner.json')),
      true,
      'Owner file inside replaced lock directory must remain untouched'
    );
    fs.rmSync(lockPath3, { recursive: true, force: true });
  } finally {
    rmSafe(tmpDir);
  }
}));

test('asar-patcher, electron-host-lifecycle-port, and manifest-loader enforce TOCTOU and boundary guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0168', () => {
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
    assert.equal(resHlDist.phase, 'DIST_RUNTIME_MISSING');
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
}));

// ============================================================================
// 5. Input Validation & SemVer Null-Comparison Guards
// ============================================================================
test('parseGitHubRepoUrl rejects malformed percent-encoding without throwing URIError and update-manager guards compareSemver null', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0169', () => {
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
}));

// ============================================================================
// 6. SDK Boundary Coverage (test-host.js & ag-addon.js >= 95% Individual)
// ============================================================================
test('SDK createTestHost enforces remote-web port mutation/disconnect boundaries and restricted port guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0170', async () => {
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
}));

test('SDK ag-addon CLI enforces hardlink overwrite rejection, nested manifest + mainHookScript packaging, and error propagation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0171', () => {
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
    fs.writeFileSync(path.join(ambigDir, 'addon-manifest.v4.json'), '{}', 'utf8');
    const ambigBuild = agAddonCli.cmdBuildOrPack(ambigDir, 'build');
    assert.equal(ambigBuild.ok, false);
    assert.equal(ambigBuild.reason, 'ERR_AMBIGUOUS_MANIFEST');

    // 3. Nested --manifest with rendererBundle + mainHookScript builds & packs cleanly with SHA256SUMS.txt
    const projDir = path.join(tmpDir, 'nested-proj');
    fs.mkdirSync(path.join(projDir, 'meta'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'main'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'src', 'renderer.js'), 'module.exports = function(addonHost) { addonHost.log("ok"); };\n', 'utf8');
    fs.writeFileSync(path.join(projDir, 'main', 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'meta', 'addon-manifest.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'com.example.nested',
        displayName: 'Nested Addon',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: {
          rendererBundle: { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' },
          mainHookScript: 'main/hook.js',
        },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    const packRes = agAddonCli.runSdkCli(['pack', '--manifest', 'meta/addon-manifest.json', projDir]);
    assert.equal(packRes.ok, true, `Unexpected pack errors: ${JSON.stringify(packRes.errors)}`);
    assert.ok(packRes.rendererBundleSha256);
    assert.ok(packRes.mainHookBundleSha256);

    // 4. Hardlinked source files and hardlinked target files inside dist/ fail closed without mutating external links
    const srcRendererBuild = path.join(projDir, 'src', 'renderer.js');
    const hlSrcRendererBuild = path.join(tmpDir, 'hl-src-renderer-build.js');
    fs.linkSync(srcRendererBuild, hlSrcRendererBuild);
    const hlSrcRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(hlSrcRes.ok, false);
    fs.unlinkSync(hlSrcRendererBuild);

    const distManifest = path.join(projDir, 'dist', 'meta', 'addon-manifest.json');
    const hlManifest = path.join(tmpDir, 'hl-manifest.json');
    fs.linkSync(distManifest, hlManifest);
    const prevManifestSentinel = fs.readFileSync(hlManifest, 'utf8');
    const hlManifestRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(hlManifestRes.ok, false);
    assert.ok(hlManifestRes.errors.some((e) => /hardlink/i.test(e)));
    assert.equal(fs.readFileSync(hlManifest, 'utf8'), prevManifestSentinel);
    assert.equal(fs.lstatSync(hlManifest).nlink, 2);
    fs.unlinkSync(hlManifest);

    const distRenderer = path.join(projDir, 'dist', 'src', 'renderer.js');
    const hlDistSentinel = path.join(tmpDir, 'hl-dist-sentinel.js');
    fs.linkSync(distRenderer, hlDistSentinel);
    const prevSentinel = fs.readFileSync(hlDistSentinel, 'utf8');
    const swapRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(swapRes.ok, false);
    assert.ok(swapRes.errors.some((e) => /hardlink/i.test(e)));
    assert.equal(fs.readFileSync(hlDistSentinel, 'utf8'), prevSentinel, 'fail-closed guard must not mutate external hardlink');
    assert.equal(fs.lstatSync(hlDistSentinel).nlink, 2);
    fs.unlinkSync(hlDistSentinel);

    const distSums = path.join(projDir, 'dist', 'SHA256SUMS.txt');
    const hlSums = path.join(tmpDir, 'hl-sums.txt');
    fs.linkSync(distSums, hlSums);
    const prevSumsSentinel = fs.readFileSync(hlSums, 'utf8');
    const hlSumsRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(hlSumsRes.ok, false);
    assert.ok(hlSumsRes.errors.some((e) => /hardlink/i.test(e)));
    assert.equal(fs.readFileSync(hlSums, 'utf8'), prevSumsSentinel);
    assert.equal(fs.lstatSync(hlSums).nlink, 2);
    fs.unlinkSync(hlSums);

    // 5. Non-regular file or junction at dist/ target fails closed without replacement
    fs.rmSync(path.join(projDir, 'dist'), { recursive: true, force: true });
    fs.writeFileSync(path.join(projDir, 'dist'), 'not-a-dir', 'utf8');
    const distIsFileRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(distIsFileRes.ok, false);
    fs.unlinkSync(path.join(projDir, 'dist'));

    const outsideDistTarget = path.join(tmpDir, 'outside-dist');
    fs.mkdirSync(outsideDistTarget, { recursive: true });
    fs.symlinkSync(outsideDistTarget, path.join(projDir, 'dist'), process.platform === 'win32' ? 'junction' : 'dir');
    const distIsJuncRes = agAddonCli.cmdBuildOrPack(projDir, 'build', { manifest: 'meta/addon-manifest.json' });
    assert.equal(distIsJuncRes.ok, false);
    fs.rmSync(path.join(projDir, 'dist'), { recursive: true, force: true });

    // 6. Throwing workspace validator fails closed instead of silently falling through
    const throwingValidator = path.join(tmpDir, 'bad-validator.js');
    fs.writeFileSync(throwingValidator, 'throw new Error("broken validator");\n', 'utf8');
    const fallbackCheck = agAddonCli.cmdCheck(projDir, {
      manifest: 'meta/addon-manifest.json',
      validatorCandidates: [
        throwingValidator,
        path.join(ROOT, 'src', 'core', 'manifest-validator.js'),
      ],
    });
    assert.equal(fallbackCheck.ok, false);
    assert.equal(fallbackCheck.reason, 'ERR_SDK_MANIFEST_VALIDATOR_UNAVAILABLE');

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
}));

test('net-fetch-broker isolates throwing lease headers, DNS-phase aborts, and redirect-phase timeouts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0172', async () => {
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
}));

// ============================================================================
// 8. SDK CLI (ag-addon) & Test Host Fail-Closed Boundaries
// ============================================================================
test('ag-addon CLI enforces reserved pluginId rejection, non-dir ancestor checks, atomic temp cleanup, and Acorn fail-closed guard', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0173', () => {
  const tmp = makeTempDir('extenra-sdk-cli-edge-');
  const Module = require('node:module');
  try {
    // 1. Windows reserved device names are rejected as pluginId
    const reservedRes = agAddonCli.cmdInit(path.join(tmp, 'res-id'), 'con');
    assert.equal(reservedRes.ok, false);
    assert.equal(reservedRes.reason, agAddonCli.SDK_CLI_ERROR.INVALID_PLUGIN_ID);

    // 2. Non-directory ancestor (regular file as parent directory) is rejected
    const fileAncestor = path.join(tmp, 'file-parent');
    fs.writeFileSync(fileAncestor, 'not-a-dir', 'utf8');
    const nestedUnderFile = path.join(fileAncestor, 'sub');
    const ancRes = agAddonCli.cmdInit(nestedUnderFile, 'valid-addon');
    assert.equal(ancRes.ok, false);
    assert.match(ancRes.errors.join(' '), /Symlink ancestor|Cannot inspect|non-symlink directory/i);

    // 3. cmdCheck reports missing schemaVersion & pluginId cleanly with null fields
    const minDir = path.join(tmp, 'min-manifest');
    fs.mkdirSync(minDir, { recursive: true });
    fs.writeFileSync(path.join(minDir, 'addon-manifest.json'), JSON.stringify({ displayName: 'Minimal' }), 'utf8');
    const minCheck = agAddonCli.cmdCheck(minDir);
    assert.equal(minCheck.ok, false);
    assert.equal(minCheck.pluginId, null);
    assert.equal(minCheck.schemaVersion, null);

    // 4. cmdBuildOrPack refuses non-directory dist target and packs custom rendererBundle.rootDir cleanly
    const projDir = path.join(tmp, 'proj-root-entry');
    const initOk = agAddonCli.cmdInit(projDir, 'edge-addon');
    assert.equal(initOk.ok, true);
    fs.writeFileSync(path.join(projDir, 'dist'), 'file-blocking-dist', 'utf8');
    const buildDirCollision = agAddonCli.cmdBuildOrPack(projDir, 'build');
    assert.equal(buildDirCollision.ok, false);
    assert.match(buildDirCollision.errors.join(' '), /non-directory|non-symlink directory/i);
    fs.unlinkSync(path.join(projDir, 'dist'));

    // Custom rendererBundle rootDir builds cleanly
    const customBundleProj = path.join(tmp, 'proj-custom-bundle');
    assert.equal(agAddonCli.cmdInit(customBundleProj, 'flat-addon').ok, true);
    const flatManifestPath = path.join(customBundleProj, 'addon-manifest.json');
    const flatManifest = JSON.parse(fs.readFileSync(flatManifestPath, 'utf8'));
    flatManifest.entry.rendererBundle = { rootDir: 'bundle', entryFile: 'index.js', format: 'cjs' };
    fs.writeFileSync(flatManifestPath, JSON.stringify(flatManifest, null, 2), 'utf8');
    fs.mkdirSync(path.join(customBundleProj, 'bundle'), { recursive: true });
    fs.writeFileSync(
      path.join(customBundleProj, 'bundle', 'index.js'),
      'module.exports = function(addonHost) { addonHost.ui.showToast({ message: "hi" }); };\n',
      'utf8'
    );
    const flatBuild = agAddonCli.cmdBuildOrPack(customBundleProj, 'pack');
    assert.equal(flatBuild.ok, true);
    assert.equal(fs.existsSync(path.join(customBundleProj, 'dist', 'bundle', 'index.js')), true);

    // 5. Atomic write failure cleans up temp file and surfaces error cleanly in cmdInit & cmdBuildOrPack
    const failWriteDir = path.join(tmp, 'fail-write-init');
    const origWriteFileSync = fs.writeFileSync;
    const origRenameSync = fs.renameSync;
    try {
      fs.writeFileSync = (fdOrPath, ...rest) => {
        if (typeof fdOrPath === 'number') {
          const e = new Error('SIMULATED_DISK_FULL');
          e.code = 'ENOSPC';
          throw e;
        }
        return origWriteFileSync.call(fs, fdOrPath, ...rest);
      };
      const initWriteFail = agAddonCli.cmdInit(failWriteDir, 'fail-write-addon');
      assert.equal(initWriteFail.ok, false);
      assert.match(initWriteFail.errors.join(' '), /SIMULATED_DISK_FULL/);
      const leftoverTmp1 = fs.readdirSync(failWriteDir).filter((n) => n.includes('.tmp.'));
      assert.deepEqual(leftoverTmp1, [], 'Atomic write failure must clean up .tmp file');

      const buildManifestFail = agAddonCli.cmdBuildOrPack(projDir, 'build');
      assert.equal(buildManifestFail.ok, false);
      assert.match(buildManifestFail.errors.join(' '), /SIMULATED_DISK_FULL/);
    } finally {
      fs.writeFileSync = origWriteFileSync;
    }

    // Rename failure during copyEntryToDist and SHA256SUMS write cleans up temp files
    let renameCalls = 0;
    try {
      fs.renameSync = (src, dst) => {
        renameCalls += 1;
        if (renameCalls === 2) {
          const e = new Error('SIMULATED_COPY_RENAME_FAIL');
          e.code = 'EACCES';
          throw e;
        }
        if (renameCalls === 5) {
          const e = new Error('SIMULATED_SHA_RENAME_FAIL');
          e.code = 'EACCES';
          throw e;
        }
        return origRenameSync.call(fs, src, dst);
      };
      const copyFail = agAddonCli.cmdBuildOrPack(projDir, 'build');
      assert.equal(copyFail.ok, false);
      assert.match(copyFail.errors.join(' '), /SIMULATED_COPY_RENAME_FAIL/);
      const shaFail = agAddonCli.cmdBuildOrPack(projDir, 'build');
      assert.equal(shaFail.ok, false);
      assert.match(shaFail.errors.join(' '), /SIMULATED_SHA_RENAME_FAIL/);
      assert.equal(fs.existsSync(path.join(projDir, 'dist')), false, 'Failed atomic build must not materialize partial dist/');
      const leftoverStageOrTmp = fs.readdirSync(projDir).filter((n) => n.includes('.tmp.') || n.startsWith('dist.stage') || n.startsWith('.dist-stage'));
      assert.deepEqual(leftoverStageOrTmp, [], 'Atomic rename failure must clean up staging and .tmp artifacts');
    } finally {
      fs.renameSync = origRenameSync;
    }

    // 6. scanUnsafeSinksAst fails closed with ERR_SDK_ACORN_UNAVAILABLE if Acorn cannot be loaded
    const origResolveFilename = Module._resolveFilename;
    const origLstat = fs.lstatSync;
    try {
      Reflect.set(fs, 'lstatSync', function patchedLstat(p, opts) {
        if (String(p).endsWith('acorn.cjs')) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
        return origLstat.call(fs, p, opts);
      });
      Module._resolveFilename = function patchedResolve(request, parent, isMain, options) {
        if (
          request === 'acorn' ||
          String(request).endsWith('acorn.cjs') ||
          String(request).endsWith(`${path.sep}acorn`)
        ) {
          throw Object.assign(new Error('SIMULATED_MISSING_ACORN'), { code: 'MODULE_NOT_FOUND' });
        }
        return origResolveFilename.call(this, request, parent, isMain, options);
      };
      const noAcorn = agAddonCli.scanUnsafeSinksAst('const x = 1;');
      assert.equal(noAcorn.ok, false);
      assert.deepEqual(noAcorn.violations, [agAddonCli.SDK_CLI_ERROR.ACORN_UNAVAILABLE]);
    } finally {
      Module._resolveFilename = origResolveFilename;
      Reflect.set(fs, 'lstatSync', origLstat);
    }
  } finally {
    rmSafe(tmp);
  }
}));

test('SDK test-host enforces settings JSON validation, read-only config scopes, DOM getRootNode, and default update fallback via public AddonContextV3', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0174', async () => {
  const desktopHost = createTestHost({
    surface: 'desktop',
    hostVersion: '5.0.1',
    updateState: null,
    configScopes: {
      'cfg.ro': { data: { k: 1 }, sha256: 'sha-ro-1', supportsRefresh: false, supportsBackups: true, actions: ['reload'] },
      'cfg.fresh': { data: {}, sha256: 'sha-fresh-0', supportsRefresh: false, supportsBackups: true, actions: [] },
    },
  });

  // 1. Mock DOM getRootNode returns ShadowRoot, ownerDocument, or detached root cleanly
  const hostEl = desktopHost.doc.createElement('div');
  const sr = hostEl.attachShadow({ mode: 'open' });
  const inShadow = desktopHost.doc.createElement('span');
  sr.appendChild(inShadow);
  assert.equal(inShadow.getRootNode(), sr);
  desktopHost.doc.body.appendChild(hostEl);
  assert.equal(hostEl.getRootNode(), desktopHost.doc);
  const detachedEl = desktopHost.doc.createElement('div');
  assert.equal(detachedEl.getRootNode(), detachedEl);

  // 2. Mount trusted plugin with read-only + fresh rw config scopes, settingsBridge, and loopback permission
  const ctxRo = await desktopHost.mountPlugin(
    {
      schemaVersion: 3,
      apiVersion: 3,
      pluginId: 'com.example.ro',
      displayName: 'RO Addon',
      version: '',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      settingsBridge: { rejectSecrets: true },
      permissions: {
        configBridge: {
          scopes: [null, { scopeId: 123 }, { scopeId: 'cfg.ro', access: 'ro' }, { scopeId: 'cfg.fresh', access: 'rw' }],
        },
        net: { localLoopback: ['api'] },
      },
    },
    () => {}
  );

  // saveSettings rejects non-object payloads (string / array) via kernel guard
  await assert.rejects(() => ctxRo.settingsBridge.save('{broken'), /ERR_SETTINGS_MUST_BE_OBJECT/);
  await assert.rejects(() => ctxRo.settingsBridge.save([1, 2, 3]), /ERR_SETTINGS_MUST_BE_OBJECT/);

  // read-only config scope denies both write and restoreBackup fail-closed
  await assert.rejects(() => ctxRo.configBridge.write('cfg.ro', { k: 2 }), /ERR_CONFIG_SCOPE_READ_ONLY/);
  await assert.rejects(() => ctxRo.configBridge.restoreBackup('cfg.ro'), /ERR_CONFIG_SCOPE_READ_ONLY/);

  // Declared empty rw scope reports empty backups cleanly and accepts valid writes
  const emptyBackups = await ctxRo.configBridge.listBackups('cfg.fresh');
  assert.equal(emptyBackups.ok, true);
  assert.deepEqual(emptyBackups.backups, []);
  const freshWrite = await ctxRo.configBridge.write('cfg.fresh', { fresh: true });
  assert.equal(freshWrite.ok, true);

  // Undeclared loopback target fails closed via authorizePluginPortTarget
  const badPortTarget = await ctxRo.net.resolvePort('undeclared-svc');
  assert.equal(badPortTarget.ok, false);

  // Default updates API when updateState is empty returns up-to-date, then reflects emitted update status
  const status0 = await ctxRo.updates.getStatus();
  assert.equal(status0.ok, true);
  assert.equal(status0.updateAvailable, false);
  const req0 = await ctxRo.updates.requestUpdate();
  assert.equal(req0.ok, false);
  assert.equal(req0.reason, 'ERR_ALREADY_UP_TO_DATE');
  desktopHost.emitUpdateStatus('com.example.ro', null);
  desktopHost.emitUpdateStatus('com.example.ro', { updateAvailable: true, latestVersion: '2.0.0' });
  const req1 = await ctxRo.updates.requestUpdate();
  assert.equal(req1.ok, true);
  assert.equal(req1.applied, true);
  assert.equal(req1.version, '2.0.0');

  // netFetch with null init falls back cleanly to empty object & unconfigured handler error
  const nullInitHost = createTestHost({ surface: 'desktop', hostVersion: '5.0.1' });
  const ctxNullNet = await nullInitHost.mountPlugin(
    {
      schemaVersion: 3,
      apiVersion: 3,
      pluginId: 'com.example.nullnet',
      displayName: 'Null Net',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      permissions: { net: { httpsHosts: ['example.com'] } },
    },
    () => {}
  );
  const nullInitRes = await ctxNullNet.net.fetch('https://example.com/a', null);
  assert.equal(nullInitRes.ok, false);
  assert.equal(nullInitRes.reason, 'ERR_TEST_HOST_NET_HANDLER_NOT_CONFIGURED');
  nullInitHost.disposePlugin('com.example.nullnet');

  desktopHost.disposePlugin('com.example.ro');
}));

// ============================================================================
// 9. Primordials Spec Parity, CLI Pubkey Guards, Manifest & Analyzer Boundaries
// ============================================================================
test('primordials _StringReplace and _StringSplit preserve full ECMAScript semantics under RegExp/Array tampering', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0175', () => {
  const prim = require('../../src/runtime/renderer/primordials');
  const origReplace = RegExp.prototype[Symbol.replace];
  const origSplit = RegExp.prototype[Symbol.split];
  const origExec = RegExp.prototype.exec;
  try {
    RegExp.prototype[Symbol.replace] = () => 'HIJACKED';
    RegExp.prototype[Symbol.split] = () => ['HIJACKED'];
    RegExp.prototype.exec = () => null;

    // _StringReplace: string search (match, miss), non-object search, non-global regex (match, miss)
    assert.equal(prim._StringReplace('hello world', 'world', 'extenra'), 'hello extenra');
    assert.equal(prim._StringReplace('hello world', 'missing', 'x'), 'hello world');
    assert.equal(prim._StringReplace('hello', null, 'x'), 'hello');
    assert.equal(prim._StringReplace('a1b2', /(\d)/, '[$1]'), 'a[1]b2');
    assert.equal(prim._StringReplace('abc', /(\d)/, '[$1]'), 'abc');

    // Replacement $-escapes: $$, $&, $`, $', $1, $10 (2-digit), undefined group, out-of-range $99, unknown $q
    assert.equal(prim._StringReplace('pre-MID-post', /MID/, '$$|$&|$`|$' + "'|$q|$9"), 'pre-$|MID|pre-|-post|$q|$9-post');
    const tenGroupRe = /(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)?/;
    assert.equal(prim._StringReplace('abcdefghij', tenGroupRe, '$10-$11-$12-$1'), 'j--a2-a');
    assert.equal(prim._StringReplace('a-b', /([a-z])/g, (m, g1, idx) => `${g1.toUpperCase()}${idx}`), 'A0-B2');
    // Zero-length global match advances safely without infinite loop
    assert.equal(prim._StringReplace('ab', /a*/g, 'X'), 'XXbX');

    // _StringSplit: limit=0, undefined sep, empty string sep, string sep with/without limit, regex with capture & zero-length
    assert.deepEqual(prim._StringSplit('a,b', ',', 0), []);
    assert.deepEqual(prim._StringSplit('abc', undefined), ['abc']);
    assert.deepEqual(prim._StringSplit('abc', ''), ['a', 'b', 'c']);
    assert.deepEqual(prim._StringSplit('abc', '', 2), ['a', 'b']);
    assert.deepEqual(prim._StringSplit('a,b,c', ','), ['a', 'b', 'c']);
    assert.deepEqual(prim._StringSplit('a,b,c', ',', 2), ['a', 'b']);
    assert.deepEqual(prim._StringSplit('a1b2c', /(\d)/), ['a', '1', 'b', '2', 'c']);
    assert.deepEqual(prim._StringSplit('a1b2c', /(\d)/g, 3), ['a', '1', 'b']);
    assert.deepEqual(prim._StringSplit('ab', /a*/), ['', 'b']);

    // _ArraySlice index boundaries (NaN, negative, out-of-range, non-array-like)
    assert.deepEqual(prim._ArraySlice(null), []);
    assert.deepEqual(prim._ArraySlice(['a', 'b', 'c'], Number.NaN, 2), ['a', 'b']);
    assert.deepEqual(prim._ArraySlice(['a', 'b', 'c'], -2, -1), ['b']);
    assert.deepEqual(prim._ArraySlice(['a', 'b', 'c'], 5, 10), []);
    assert.deepEqual(prim._ArraySlice(['a', 'b', 'c'], 1, Number.NaN), []);
  } finally {
    RegExp.prototype[Symbol.replace] = origReplace;
    RegExp.prototype[Symbol.split] = origSplit;
    RegExp.prototype.exec = origExec;
  }
}));

test('CLI createCliApp enforces unsafe UNC/symlink guards on --profile and trust-source --pubkey files', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0176', async () => {
  const { createCliApp } = require('../../src/cli/main');
  const tmp = makeTempDir('extenra-cli-pubkey-');
  try {
    let receivedPem = null;
    const mockLifecycle = {
      validateProfile: (p) => p,
      resolveContext: () => ({ profile: { id: 'mock' } }),
      getHostStatus: () => ({ ok: true }),
      diagnoseHost: () => ({ ok: true }),
      installHost: () => ({ ok: true }),
      rollbackHost: () => ({ ok: true }),
    };
    const mockStore = {
      planAddons: () => ({ active: [], disabled: [], rejected: [] }),
      validateManifest: () => ({ ok: true }),
      registerManifest: () => ({ ok: true }),
      unregisterManifest: () => ({ ok: true }),
      manageTrustedSources: (_ctx, payload) => {
        receivedPem = payload?.addRepo?.publicKeyPem ?? null;
        return { ok: true, payload };
      },
    };
    const app = createCliApp({ hostLifecycle: mockLifecycle, addonStore: mockStore, defaultProfile: { id: 'mock' } });

    // Unsafe UNC profile path rejected
    await assert.rejects(() => app.runCli(['--profile', '\\\\evil-host\\share\\prof.js', '--status']), /ERR_PROFILE_UNSAFE_PATH/);

    // Unsafe UNC pubkey path rejected
    await assert.rejects(
      () => app.runCli(['trust-source', 'add-repo', 'owner/repo', '--pubkey', '\\\\evil-host\\share\\k.pem']),
      /ERR_PUBKEY_UNSAFE_PATH/
    );

    // Directory passed as pubkey rejected as non-regular
    const pubDir = path.join(tmp, 'key-dir');
    fs.mkdirSync(pubDir, { recursive: true });
    await assert.rejects(
      () => app.runCli(['trust-source', 'add-repo', 'owner/repo', '--pubkey', pubDir]),
      /ERR_PUBKEY_SYMLINK_FORBIDDEN/
    );

    // Junction ancestor for pubkey rejected
    const realKeyDir = path.join(tmp, 'real-keys');
    fs.mkdirSync(realKeyDir, { recursive: true });
    const pemFile = path.join(realKeyDir, 'pub.pem');
    fs.writeFileSync(pemFile, '-----BEGIN PUBLIC KEY-----\nTESTKEY\n-----END PUBLIC KEY-----\n', 'utf8');
    const juncDir = path.join(tmp, 'junc-keys');
    fs.symlinkSync(realKeyDir, juncDir, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(
      () => app.runCli(['trust-source', 'add-repo', 'owner/repo', '--pubkey', path.join(juncDir, 'pub.pem')]),
      /ERR_PUBKEY_SYMLINK_FORBIDDEN/
    );

    // Valid regular pubkey PEM file is read and forwarded
    const addRes = await app.runCli(['trust-source', 'add-repo', 'owner/repo', '--pubkey', pemFile, '--plugin-ids', 'a,b']);
    assert.equal(addRes.ok, true);
    assert.match(receivedPem, /BEGIN PUBLIC KEY/);
  } finally {
    rmSafe(tmp);
  }
}));

test('manifest-validator and js-sink-analyzer enforce surface, document-transform, Blob, BigInt, and DOM-list boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0177', () => {
  const { createManifestValidator } = require('../../src/core/manifest-validator');
  const customValidator = createManifestValidator({ validators: { 4: () => true } });
  const baseManifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'com.example.mvbound',
    displayName: 'MV Bound',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
  };

  // Surface incompatibility rejected
  const surfErr = customValidator.validate(
    { ...baseManifest, compatibility: { surfaces: ['remote-web'] } },
    { hostSurface: 'desktop' }
  );
  assert.equal(surfErr.ok, false);
  assert.equal(surfErr.reason, 'ERR_INCOMPATIBLE_HOST_SURFACE');

  // document-transform shadow: true & respectsNoTranslate: false rejected
  const shadowDtErr = customValidator.validate({
    ...baseManifest,
    uiSlots: [{ slotId: 'dt1', slot: 'document-transform', shadow: true, scope: 'native-host-only' }],
  });
  assert.equal(shadowDtErr.ok, false);
  assert.equal(shadowDtErr.reason, 'ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW');

  const noTransErr = customValidator.validate({
    ...baseManifest,
    isolation: { respectsNoTranslate: false },
    uiSlots: [{ slotId: 'dt2', slot: 'document-transform', shadow: false, scope: 'native-host-only' }],
  });
  assert.equal(noTransErr.ok, false);
  assert.equal(noTransErr.reason, 'ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE');

  // Non-boolean settingsBridge.rejectSecrets and invalid services rejected
  const badRejectSecrets = customValidator.validate({
    ...baseManifest,
    settingsBridge: { fileName: 'prefs.json', rejectSecrets: 'yes' },
  });
  assert.equal(badRejectSecrets.ok, false);
  assert.equal(badRejectSecrets.reason, 'ERR_MANIFEST_SCHEMA_INVALID');

  const badSvc = customValidator.validate({
    ...baseManifest,
    permissions: { services: { provide: ['invalid service name!'] } },
  });
  assert.equal(badSvc.ok, false);

  // js-sink-analyzer: Blob without options / dynamic type, BigInt() radix, DOM list .item()/.children, getPrototypeOf(location)
  const mustBlock = [
    "const u = URL.createObjectURL(new Blob(['<script>1</script>'])); window.open(u);",
    "const u = URL.createObjectURL(new Blob(['x'], {})); location.assign(u);",
    "const b = BigInt('1960303047177089').toString(36); location.href = b + ':1';",
    "const n = BigInt(31336515).toString(36); const p = n + 'HTML'; document.body[p] = '<b>x</b>';",
    "const el = document.querySelectorAll('div').item(0); el.innerHTML = '<b>x</b>';",
    "const el = document.children[0]; el.innerHTML = '<b>x</b>';",
    "const proto = Object.getPrototypeOf(document.body); Object.getOwnPropertyDescriptor(proto, dynKey);",
    "const lproto = Object.getPrototypeOf(location); Object.getOwnPropertyDescriptor(lproto, dynKey);",
    `const bytes = new Uint8Array([${new Array(55).fill('65').join(',')}]); const s = new TextDecoder('utf-8').decode(bytes); document.body[s] = 'x';`,
  ];
  for (const code of mustBlock) {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `Expected analyzer to block: ${code}`);
  }
  // Benign BigInt invalid string parse + negative BigInt literal + safe text/plain Blob download stay allowed
  const benignAst = acorn.parse(
    "const bad = BigInt('not-a-num'); const neg = (-42n).toString(10); const u = URL.createObjectURL(new Blob([neg], { type: 'text/plain' })); console.log(bad, u);",
    { ecmaVersion: 'latest', sourceType: 'script' }
  );
  assert.equal(analyzeEstreeProgram(benignAst).ok, true);
}));

test('renderer-injector handles stage errors, denied stage handles, mid-stage navigation aborts, and post-startup settings catchup', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0178', async () => {
  const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
  const crypto = require('node:crypto');
  const tmp = makeTempDir('extenra-rinj-edge-');
  try {
    const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const makeBundleDir = (name) => {
      const pDir = path.join(tmp, name);
      const bRoot = path.join(pDir, 'src');
      fs.mkdirSync(bRoot, { recursive: true });
      fs.writeFileSync(path.join(bRoot, 'index.js'), 'module.exports = function(addonHost) { addonHost.log("ok"); };\n', 'utf8');
      return { pluginRootDir: pDir, rendererBundleRoot: bRoot };
    };
    const bundleA = makeBundleDir('plug-a');
    const bundleB = makeBundleDir('plug-b');
    const bundleC = makeBundleDir('plug-c');
    const bundleD = makeBundleDir('plug-d');
    const catchupSha = snapshotRendererBundleInMemory(bundleC.pluginRootDir, bundleSpec).bundleSha256;

    let curUrl = 'https://app.example.test/home';
    let docGenId = 1;
    const originResolver = {
      isSessionAllowed: () => true,
      isAllowedUrl: (u) => typeof u === 'string' && u.startsWith('https://app.example.test/'),
      getState: () => ({ docGenId, activeNonce: 'n1', pinnedUrl: curUrl }),
      rotateGeneration: () => ({ docGenId, activeNonce: 'n1', pinnedUrl: curUrl }),
    };

    const calls = [];
    let snapReadCount = 0;
    const settingsBridge = {
      readSnapshotForPlugin: () => {
        snapReadCount += 1;
        return { revision: snapReadCount, status: 'ok', sha256: `sha-${snapReadCount}`, data: { rev: snapReadCount } };
      },
      syncPlugins: () => {},
    };

    const makeAddon = (id, bundleDirs, extra = {}) => ({
      pluginId: id,
      resolvedEntries: {
        pluginRootDir: bundleDirs.pluginRootDir,
        rendererBundleRoot: bundleDirs.rendererBundleRoot,
      },
      manifest: {
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: id,
        displayName: id,
        version: '1.0.0',
        trustLevel: extra.trustLevel || 'restricted',
        entry: { rendererBundle: bundleSpec },
        capabilities: ['renderer'],
        ...(extra.settingsBridge ? { settingsBridge: extra.settingsBridge } : {}),
      },
    });

    let activeAddons = [
      makeAddon('com.example.stage-throw', bundleA),
      makeAddon('com.example.stage-deny', bundleB),
      makeAddon('com.example.catchup', bundleC, {
        trustLevel: 'trusted',
        settingsBridge: { fileName: 'prefs.json', maxBytes: 4096 },
      }),
    ];

    const lifecycleStates = new Map();
    const injector = createRendererInjector({
      kernelBundleSource: '/* mock-kernel */',
      originResolver,
      strictTrustPolicy: true,
      lifecycleStates,
      planProvider: () => ({ active: activeAddons }),
      policyProvider: () => ({
        schemaVersion: 2,
        approved: { 'com.example.catchup': { rendererMode: 'bundle', rendererBundleSha256: catchupSha } },
      }),
      settingsBridge,
    });

    const contents = {
      id: 901,
      isDestroyed: () => false,
      getURL: () => curUrl,
      executeJavaScriptInIsolatedWorld: async (_worldId, scripts) => {
        const code = scripts[0].code;
        calls.push(code);
        if (code.includes('/* mock-kernel */')) return { ok: true, hasBridge: true };
        if (code.includes('com.example.stage-throw')) throw new Error('STAGE_IPC_BOOM');
        if (code.includes('com.example.stage-deny')) return { ok: false, reason: 'STAGE_QUOTA_DENIED' };
        if (code.includes('stagePluginHandle') && code.includes('com.example.catchup')) {
          return { ok: true, runNonce: 'nonce-catchup' };
        }
        if (code.includes('stagePluginHandle') && code.includes('com.example.abort')) {
          docGenId += 1;
          return { ok: true, runNonce: 'nonce-abort' };
        }
        if (code.includes('runStagedModuleBundle')) return { ok: true };
        return { ok: true };
      },
    };

    await injector.scheduleSync(contents);
    const { LIFECYCLE_STATES } = require('../../src/core/domain-enums');
    assert.equal(lifecycleStates.get('com.example.stage-throw'), LIFECYCLE_STATES.FAILED);
    assert.equal(lifecycleStates.get('com.example.stage-deny'), LIFECYCLE_STATES.FAILED);
    assert.equal(lifecycleStates.get('com.example.catchup'), LIFECYCLE_STATES.ACTIVE);
    assert.equal(injector.isPluginActiveInWindow(901, 'com.example.catchup'), true);
    const errs = injector.collectRendererErrors();
    assert.ok(errs.some((e) => e.pluginId === 'com.example.stage-throw' && e.detail.includes('STAGE_IPC_BOOM')));
    assert.ok(errs.some((e) => e.pluginId === 'com.example.stage-deny' && e.detail.includes('STAGE_QUOTA_DENIED')));
    assert.ok(
      calls.some((c) => c.includes('pushPluginSettings("com.example.catchup"')),
      'Expected post-startup settings catchup push when settings file changed during async startup'
    );

    // Mid-stage document generation change clears staged handle cleanly
    activeAddons = [makeAddon('com.example.abort', bundleD)];
    await injector.scheduleSync(contents);
    assert.ok(
      calls.some((c) => c.includes('clearStagedHandle("nonce-abort"')),
      'Expected clearStagedHandle cleanup on mid-stage document generation abort'
    );
  } finally {
    rmSafe(tmp);
  }
}));
