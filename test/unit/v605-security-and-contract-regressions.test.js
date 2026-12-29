'use strict';

/**
 * Focused regression tests for parser/analyzer soundness, build-time hygiene,
 * CLI/SDK validation, adapter filesystem safety, main-runtime security boundaries,
 * remote-web URL/prototype guards, and renderer isolation invariants.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const acorn = require('../../packages/sdk/dist/acorn.cjs');
const { analyzeEstreeProgram, analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');
const buildRuntime = require('../../scripts/build-runtime');
const buildHub = require('../../scripts/build-hub');
const { compileSchemaValidator } = require('../../src/core/json-schema-validator');
const agAddon = require('../../packages/sdk/bin/ag-addon');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { createEnvLauncherTransport, filterSafeNodeOptions } = require('../../src/adapters/electron/env-launcher-transport');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const antigravityProfile = require('../../src/profiles/antigravity');
const fsSafety = require('../../src/adapters/fs-safety');
const fsLock = require('../../src/adapters/fs-lock-atomic');
const { writeFileScopeSnapshot } = require('../../src/runtime/main/config-bridge');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { createPluginStorageStore } = require('../../src/runtime/main/plugin-storage-store');
const { patchLoaderShimVersionAndRuntime, verifyDistRuntimeTreeIntegrity } = require('../../src/runtime/main/host-self-updater');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
const { verifyEd25519Signature } = require('../../src/runtime/main/trusted-asset-verifier');
const { installAddonFromGitHub, syncPluginDirectoryPreservingData } = require('../../src/runtime/main/github-addon-installer');
const domGuard = require('../../src/adapters/remote-web/dom-guard');
const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { validateSafeCssText } = require('../../src/runtime/renderer/style-manager');
const promiseSafe = require('../../src/runtime/renderer/promise-safe');
const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
const { createSlotManager } = require('../../src/runtime/renderer/slot-manager');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createSchemaUiController } = require('../../src/runtime/renderer/ui-schema-renderer');
const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function parseProgram(source) {
  return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
}

function analyzeSingle(source) {
  return analyzeEstreeProgram(parseProgram(source), { fileName: 'sample.js' });
}

function analyzeGraph(files, entry = 'entry.js') {
  const modules = new Map();
  for (const [id, src] of Object.entries(files)) {
    modules.set(id, src);
  }
  return analyzeModuleGraph(modules, entry, { acorn });
}

function withPatchedProto(proto, key, descriptor, fn) {
  const hadOwn = Object.prototype.hasOwnProperty.call(proto, key);
  const prev = hadOwn ? Object.getOwnPropertyDescriptor(proto, key) : null;
  Object.defineProperty(proto, key, { configurable: true, enumerable: true, ...descriptor });
  try {
    return fn();
  } finally {
    if (hadOwn && prev) Object.defineProperty(proto, key, prev);
    else delete proto[key];
  }
}

function makeFakeDom() {
  const listenersByNode = new WeakMap();
  const makeNode = (tag) => {
    const attrs = new Map();
    const children = [];
    const node = {
      nodeType: tag === '#text' ? 3 : 1,
      tagName: String(tag || 'div').toUpperCase(),
      nodeName: String(tag || 'div').toUpperCase(),
      style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } },
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      parentNode: null,
      parentElement: null,
      children,
      childNodes: children,
      ownerDocument: null,
      shadowRoot: null,
      classList: {
        add(...cls) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          for (const c of cls) cur.add(c);
          node.className = Array.from(cur).join(' ');
        },
        remove(...cls) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          for (const c of cls) cur.delete(c);
          node.className = Array.from(cur).join(' ');
        },
        contains(c) {
          return String(node.className || '').split(/\s+/).includes(c);
        },
      },
      setAttribute(k, v) { attrs.set(String(k).toLowerCase(), String(v)); },
      getAttribute(k) { return attrs.has(String(k).toLowerCase()) ? attrs.get(String(k).toLowerCase()) : null; },
      hasAttribute(k) { return attrs.has(String(k).toLowerCase()); },
      removeAttribute(k) { attrs.delete(String(k).toLowerCase()); },
      appendChild(child) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = node;
        child.parentElement = node.nodeType === 1 ? node : null;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
          child.parentElement = null;
        }
        return child;
      },
      replaceChildren(...next) {
        for (const c of children) { c.parentNode = null; c.parentElement = null; }
        children.length = 0;
        for (const c of next) node.appendChild(c);
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) {
        let map = listenersByNode.get(node);
        if (!map) { map = new Map(); listenersByNode.set(node, map); }
        const list = map.get(type) || [];
        list.push(fn);
        map.set(type, list);
      },
      removeEventListener(type, fn) {
        const map = listenersByNode.get(node);
        if (!map) return;
        const list = map.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const evt = { target: node, currentTarget: node, preventDefault() {}, stopPropagation() {}, ...ev };
        const map = listenersByNode.get(node);
        const list = map ? map.get(evt.type) || [] : [];
        for (const fn of list.slice()) fn(evt);
        return true;
      },
      focus() { doc.activeElement = node; },
      blur() { if (doc.activeElement === node) doc.activeElement = null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (el) => {
          for (const c of el.children || []) {
            if (matchesSel(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      get firstChild() { return children[0] || null; },
      get lastChild() { return children[children.length - 1] || null; },
      get nextSibling() {
        if (!node.parentNode) return null;
        const idx = node.parentNode.children.indexOf(node);
        return idx >= 0 ? node.parentNode.children[idx + 1] || null : null;
      },
      attachShadow(init) {
        const sr = makeNode('#shadow-root');
        sr.mode = init && init.mode;
        sr.host = node;
        if (sr.mode === 'open') node.shadowRoot = sr;
        return sr;
      },
      showModal() { attrs.set('open', ''); },
      close() { attrs.delete('open'); },
    };
    return node;
  };
  const matchesSel = (el, sel) => {
    const s = String(sel || '').trim();
    if (s.startsWith('.')) return el.classList.contains(s.slice(1));
    if (s.startsWith('#')) return el.getAttribute('id') === s.slice(1);
    const attrM = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s);
    if (attrM) return attrM[2] !== undefined ? el.getAttribute(attrM[1]) === attrM[2] : el.hasAttribute(attrM[1]);
    return el.tagName === s.toUpperCase();
  };
  const body = makeNode('body');
  const head = makeNode('head');
  const documentElement = makeNode('html');
  documentElement.appendChild(head);
  documentElement.appendChild(body);
  const doc = {
    body,
    head,
    documentElement,
    activeElement: null,
    createElement(tag) { const el = makeNode(tag); el.ownerDocument = doc; return el; },
    createElementNS(_ns, tag) { const el = makeNode(tag); el.ownerDocument = doc; return el; },
    createTextNode(t) { const el = makeNode('#text'); el.textContent = String(t); el.ownerDocument = doc; return el; },
    getElementById(id) { return documentElement.querySelector(`#${id}`); },
    querySelector(sel) { return documentElement.querySelector(sel); },
    querySelectorAll(sel) { return documentElement.querySelectorAll(sel); },
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    document: doc,
    location: { origin: 'https://app.example.com', href: 'https://app.example.com/' },
    navigator: { language: 'en-US' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: clearTimeout,
  };
  return { doc, win, body, makeNode };
}

// ============================================================================
// 1. js-sink-analyzer key soundness & precision regressions
// ============================================================================

test('js-sink-analyzer handles 0/0, JSON.stringify truncation, dedupeStrings, long URI normalize, and control-char URI', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0736', () => {
  const zeroDivSafe = analyzeSingle('const x = String(0 / 0); if (x === "NaN") console.log(x);');
  assert.equal(zeroDivSafe.ok, true);
  const zeroDivDyn = analyzeSingle('const k = String(0 / 0); globalThis[k]("x");');
  assert.equal(zeroDivDyn.ok, false);

  const truncJson = analyzeSingle(
    `const s = JSON.stringify({ a: "${'x'.repeat(200)}", b: "eval" }); globalThis[s.slice(-6, -2)]("1");`
  );
  assert.equal(truncJson.ok, false);

  const dedupeHit = analyzeSingle(
    'const arr = ["zzevalzz", "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q"]; globalThis[arr[0].slice(2, 6)]("1");'
  );
  assert.equal(dedupeHit.ok, false);

  const longNorm = analyzeSingle(
    `const u = "${' '.repeat(4100)}javascript:alert(1)"; document.body.firstChild.href = u;`
  );
  assert.equal(longNorm.ok, false);

  const ctrlUri = analyzeSingle('const u = "java\\u0009script:alert(1)"; document.body.firstChild.href = u;');
  assert.equal(ctrlUri.ok, false);
}));

test('js-sink-analyzer handles own-key ordering, Object.assign(dom, globalThis.x), 3-hop graph, Proxy traps, cross-module throw, entries non-FP, and async/generator filter', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0737', () => {
  const ownKeys = analyzeSingle('const o = { 1: "a", b: "ev", a: "al" }; const ks = Object.keys(o); globalThis[o[ks[1]] + o[ks[2]]]("1");');
  assert.equal(ownKeys.ok, false);

  const assignDom = analyzeSingle('Object.assign(document.body, globalThis.x);');
  assert.equal(assignDom.ok, false);

  const graph3 = analyzeGraph({
    'c.js': 'module.exports = { get() { return "ev" + "al"; } };',
    'b.js': 'const c = require("./c.js"); module.exports = { k: c.get() };',
    'a.js': 'const b = require("./b.js"); module.exports = { run() { return b.k; } };',
    'entry.js': 'const a = require("./a.js"); globalThis[a.run()]("1");',
  });
  assert.equal(graph3.ok, false);

  const sinkEv = 'ev' + 'al';
  for (const snippet of [
    `const p = new Proxy({}, { get() { return globalThis.${sinkEv}; } }); p.x("1");`,
    'const p = new Proxy({}, { get: () => globalThis["ev" + "al"] }); p.go("1");',
    `const h = { get(_t, k) { return globalThis[k]; } }; new Proxy({}, h)["${sinkEv}"]("1");`,
    `const p = new Proxy(function(){}, { apply() { return globalThis.${sinkEv}("1"); } }); p();`,
  ]) {
    const r = analyzeSingle(snippet);
    assert.equal(r.ok, false, `Expected Proxy snippet blocked: ${snippet}`);
  }

  const crossThrow = analyzeGraph({
    'dep.js': 'throw new Error("boom");',
    'entry.js': 'require("./dep.js"); module.exports = function () {};',
  });
  assert.equal(crossThrow.ok, true, `benign cross-module throw must pass: ${JSON.stringify(crossThrow.violations)}`);

  const crossThrowSink = analyzeGraph({
    'dep.js': 'throw "javascript:alert(1)";',
    'entry.js': 'try { require("./dep.js"); } catch (e) { location.href = e; }',
  });
  assert.equal(crossThrowSink.ok, false, 'cross-module throw into URI sink must be blocked');

  const entriesNonFp = analyzeSingle('const m = new Map([["safeKey", 1]]); const first = [...m.entries()][0][0]; console.log(first);');
  assert.equal(entriesNonFp.ok, true, `Unexpected FP on [...entries()][0][0]: ${JSON.stringify(entriesNonFp.violations)}`);

  const asyncFilter = analyzeSingle('const xs = ["ev" + "al"].filter(async () => { globalThis["ev"+"al"]("1"); return true; }); console.log(xs.length);');
  assert.equal(asyncFilter.ok, false);
  const genFilter = analyzeSingle('const xs = ["ev" + "al"].filter(function*() { yield globalThis["ev"+"al"]("1"); }); console.log(xs.length);');
  assert.equal(genFilter.ok, false);
}));

// ============================================================================
// 2. build-runtime, build-hub, json-schema-validator, SDK & CLI
// ============================================================================

test('build-runtime scanAstZeroDepFile blocks indirect bypasses and scanPublicHygiene catches internal markers without false positives', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0738', (t) => {
  const dir = makeTempDir(t, 'extenra-ast-');
  const writeAndScan = (name, code) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, code, 'utf8');
    return buildRuntime.scanAstZeroDepFile(p, { rootDir: dir });
  };
  const bypasses = [
    ['dyn-req.js', 'const name = "fs"; require(name);'],
    ['dyn-import.js', 'import("./other.js");'],
    ['create-req.js', 'const m = require("node:module"); m.createRequire(__filename);'],
    ['create-req-destr.js', 'const { createRequire } = require("node:module"); createRequire(__filename);'],
    ['dlopen.js', 'process.dlopen({}, "a.node");'],
    ['dlopen-global.js', 'globalThis.process.dlopen({}, "a.node");'],
    ['sandbox-node.js', `require("node:" + ${JSON.stringify('v' + 'm')});`],
    ['sandbox-plain.js', `require(${JSON.stringify('v' + 'm')});`],
    ['ext-dep.js', 'require("left-pad");'],
    ['abs-req.js', 'require("/etc/passwd");'],
    ['computed-req.js', 'require("./" + "a");'],
    ['var04-concat.js', 'const m = require("node:module"); m["create".concat("Require")](__filename);'],
    ['var05-charcode.js', 'const m = require("node:module"); m[String.fromCharCode(99,114,101,97,116,101,82,101,113,117,105,114,101)](__filename);'],
    ['var06-req-alias.js', `const r = require; r("node:" + ${JSON.stringify('v' + 'm')});`],
    ['var07-seq-req.js', `(0, require)(${JSON.stringify('node:' + 'v' + 'm')});`],
    ['var08-mod-req.js', `module.require(${JSON.stringify('node:' + 'v' + 'm')});`],
    ['var09-mod-load.js', `require("node:module")._load(${JSON.stringify('node:' + 'v' + 'm')});`],
    ['var10-fn-proto-ctor.js', 'Function.prototype.constructor("return 1")();'],
    ['var11-arrow-ctor.js', '(() => {}).constructor("return 1")();'],
    ['var12-seq-reflect.js', 'const m = require("node:module"); (0, Reflect.get)(m, "createRequire");'],
    ['var13-global-reflect.js', 'const m = require("node:module"); globalThis.Reflect.get(m, "createRequire");'],
    ['var14-reflect-call.js', 'const m = require("node:module"); Reflect.get.call(null, m, "createRequire");'],
    ['var15-reflect-apply.js', 'const m = require("node:module"); Reflect.apply(Reflect.get, null, [m, "createRequire"]);'],
    ['var16-gopd.js', 'const m = require("node:module"); Object.getOwnPropertyDescriptors(m);'],
    ['var17-plus-eq.js', 'const m = require("node:module"); let k = "create"; k += "Require"; m[k](__filename);'],
    ['var18-5hop.js', 'const m = require("node:module"); const a = "createRequire"; const b = a; const c = b; const d = c; const e = d; m[e](__filename);'],
    ['var19-param-key.js', 'function f(k) { const m = require("node:module"); return m[k]; } f("createRequire");'],
    ['var20-timer-str.js', 'setTimeout("1+1", 0);'],
    ['var21-proc-bind.js', 'process.binding("fs");'],
    ['var22-destr-concat.js', 'const { ["create".concat("Require")]: cr } = require("node:module"); cr(__filename);'],
    ['var23-global-concat.js', 'globalThis["ev".concat("al")]("1+1");'],
    ['var24-reverse-join.js', 'const m = require("node:module"); m["eriuqeRetaerc".split("").reverse().join("")](__filename);'],
    ['var25-new-module-compile.js', 'const Mod = require("node:module"); new Mod("x")._compile("1+1", "x.js");'],
  ];
  for (const [name, code] of bypasses) {
    const viols = writeAndScan(name, code);
    assert.ok(viols.length >= 1, `Expected AST violation for ${name} (${code})`);
  }

  const probeText = `header ${'SE' + 'C-001'} and ${'SE' + 'C-002'} and ${'Wa' + 've 1'} and ${'I' + '-0123'}`;
  const hits = buildRuntime.scanPublicHygiene(probeText, 'sample.md');
  assert.ok(hits.length >= 2, `Expected multiple hygiene violations, got ${JSON.stringify(hits)}`);
  const clean = buildRuntime.scanPublicHygiene('Uses SEC-FETCH-MODE header and follows ADR-0002 guidelines.', 'sample.md');
  assert.deepEqual(clean, []);
}));

test('build-hub rejects javascript: releaseBaseUrl and emits CSP meta tag with script-src self and valid style-src SHA-256 hash', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0739', () => {
  assert.throws(
    () => buildHub.buildHubFiles({ releaseBaseUrl: 'javascript:alert(1)' }),
    /releaseBaseUrl|https|protocol|URL/i
  );
  const files = buildHub.buildHubFiles({});
  const html = files['index.html'];
  const cspMatch = /content="([^"]*script-src[^"]*)"/i.exec(html);
  assert.ok(cspMatch, 'Expected CSP meta tag with script-src');
  assert.equal(/<script(?:\s[^>]*)?>\s*[^<\s]/i.test(html), false, 'Hub HTML must contain zero inline scripts');
  const styleShaMatch = /style-src\s+'sha256-([A-Za-z0-9+/=]+)'/.exec(cspMatch[1]);
  assert.ok(styleShaMatch, 'Expected style-src sha256 hash in CSP meta tag');
  const inlineStyleMatch = /<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/i.exec(html);
  assert.ok(inlineStyleMatch && inlineStyleMatch[1].length > 0, 'Expected inline style block matching CSP hash');
  const styleDigest = crypto.createHash('sha256').update(inlineStyleMatch[1], 'utf8').digest('base64');
  assert.equal(styleShaMatch[1], styleDigest);
}));

test('json-schema-validator handles 40-level DAG uniqueItems in bounded linear-like time', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0740', () => {
  const leaf = { a: 1, b: 2 };
  let node = leaf;
  for (let i = 0; i < 40; i += 1) {
    node = { left: node, right: node };
  }
  const validate = compileSchemaValidator({ type: 'array', uniqueItems: true });
  const t0 = Date.now();
  const dupRes = validate([node, { left: node.left, right: node.right }]);
  const uniqRes = validate([node, { left: node, right: node }]);
  const elapsed = Date.now() - t0;
  assert.equal(dupRes, false);
  assert.equal(uniqRes, true);
  assert.ok(elapsed < 2000, `DAG uniqueItems took too long: ${elapsed}ms`);
}));

test('ag-addon rejects ././src entry segments, rejects overlapping --manifest, test-host rejects undeclared config scope, and bin/addon-host rejects unknown flags', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0741', (t) => {
  const dir = makeTempDir(t, 'extenra-sdk-');
  const resRel = agAddon.resolveContainedRelativePath(dir, '././src/index.js');
  assert.equal(resRel.ok, false);
  assert.match(String(resRel.error || ''), /traversal|reserved|entry/i);

  const mfPath = path.join(dir, 'addon-manifest.json');
  const outDir = path.join(dir, 'dist-out');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'module.exports = function () {};\n', 'utf8');
  fs.writeFileSync(
    mfPath,
    JSON.stringify({
      schemaVersion: 4,
      pluginId: 'overlap-demo',
      displayName: 'Overlap Demo',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      isolation: { noTranslate: true, i18nSelfManaged: false },
    }),
    'utf8'
  );
  const overlapRes = agAddon.runSdkCli(['pack', '--dir', dir, '--manifest', mfPath, '--out', dir]);
  assert.equal(overlapRes.exitCode !== 0 || overlapRes.ok === false, true);

  const host = createTestHost({
    configScopes: { allowed: { path: 'a.json', initialData: { x: 1 } } },
  });
  return host
    .mountPlugin(
      {
        schemaVersion: 4,
        pluginId: 'cfg-deny',
        name: 'cfg-deny',
        displayName: 'Cfg Deny',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: { ui: { surfaces: ['settings'] }, configBridge: { scopes: [{ scopeId: 'allowed', access: 'read-write' }] } },
      },
      async (ctx) => {
        await assert.rejects(() => Promise.resolve().then(() => ctx.configBridge.write('undeclared', { x: 2 })), /ERR_CONFIG_SCOPE|undeclared/);
      }
    )
    .then(() => {
      const badFlag = spawnSync(process.execPath, [path.join(REPO_ROOT, 'bin', 'addon-host.js'), '--bogus-unknown-flag'], {
        encoding: 'utf8',
      });
      assert.notEqual(badFlag.status, 0);
      const verRun = spawnSync(process.execPath, [path.join(REPO_ROOT, 'bin', 'addon-host.js'), '--version'], {
        encoding: 'utf8',
      });
      assert.equal(verRun.status, 0, verRun.stderr);
      assert.match(verRun.stdout, /\d+\.\d+\.\d+/);
    });
}));

// ============================================================================
// 3. Adapters: env-launcher-transport, host-loader-builder, fs-safety, fs-lock-atomic
// ============================================================================

test('adapters harden NODE_OPTIONS, hostVersion injection, UNC unlink, zero file identity, sibling env keys, and lock nesting', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0742', async (t) => {
  assert.equal(filterSafeNodeOptions('--require /evil.cjs --no-deprecation').includes('--require'), false);
  assert.equal(filterSafeNodeOptions('node_options=--require /evil.cjs').includes('--require'), false);
  assert.equal(createEnvLauncherTransport().id, 'env-launcher-unpackaged');

  const dir = makeTempDir(t, 'extenra-adp-');
  assert.throws(
    () =>
      buildHostLoaderScriptSource(
        {
          HOME_DIR: dir,
          HOST_DATA_DIR: dir,
          RUNTIME_DIR: path.join(dir, 'rt'),
          LOADER_SCRIPT_PATH: path.join(dir, 'loader.js'),
          PLUGINS_DIR: path.join(dir, 'plugins'),
        },
        antigravityProfile.ANTIGRAVITY_HOST_PROFILE,
        { hostVersion: '6.0.5\n//injected', buildSha8: '12345678', runtimeEntryDir: path.join(dir, 'rt', '12345678') }
      ),
    /hostVersion|ERR_INVALID|newline|control|unsafe/i
  );

  // UNC path fails closed in unlinkTempNoFollowSafeAsync without touching network
  await assert.doesNotReject(() => fsSafety.unlinkTempNoFollowSafeAsync('\\\\server\\share\\file.tmp'));
  assert.equal(fsSafety.hasSameFileIdentity({ dev: 1n, ino: 0n }, { dev: 1n, ino: 0n }), false);

  const polluted = {
    PATH: '/usr/bin',
    LD_PRELOAD: 'x',
    LD_AUDIT: 'x',
    LD_LIBRARY_PATH: 'x',
    NODE_OPTIONS: 'x',
    NODE_PATH: 'x',
    ELECTRON_RUN_AS_NODE: '1',
    COMSPEC: 'x',
    PROMPT: 'x',
    PYTHONSTARTUP: 'x',
    RUBYOPT: 'x',
    PERL5OPT: 'x',
    BASH_ENV: 'x',
    ENV: 'x',
    IFS: 'x',
    CDPATH: 'x',
    SSL_CERT_FILE: 'x',
    SSL_CERT_DIR: 'x',
    SAFE_CUSTOM: 'keep',
  };
  const cleanEnv = fsSafety.sanitizeChildSpawnEnv(polluted);
  assert.equal(cleanEnv.SAFE_CUSTOM, 'keep');
  for (const k of ['LD_PRELOAD', 'LD_AUDIT', 'NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'COMSPEC', 'PYTHONSTARTUP', 'RUBYOPT', 'PERL5OPT', 'BASH_ENV', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    assert.equal(k in cleanEnv, false, `Expected ${k} stripped`);
  }

  // Nested non-cyclic lock path ops complete cleanly without deadlock, and live PID blocks stale reclaim
  const lockA = path.join(dir, 'a.lock');
  const lockB = path.join(dir, 'b.lock');
  const nestedRes = await fsLock.enqueueLockPathOp(lockA, async () =>
    fsLock.enqueueLockPathOp(lockB, async () => 'nested-ok')
  );
  assert.equal(nestedRes, 'nested-ok');

  fs.mkdirSync(lockA);
  const ownerFile = path.join(lockA, 'owner.json');
  const old = new Date(Date.now() - 120000);
  fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, token: 'live-tok', createdAtMs: Date.now() - 120000 }));
  fs.utimesSync(ownerFile, old, old);
  fs.utimesSync(lockA, old, old);
  assert.equal(fsLock.acquireExclusiveLockDetailed(lockA, 10, { retryDelaysMs: [1] }).ok, false);
}));

// ============================================================================
// 4. Main Runtime: github-addon-installer, config-bridge, host-admin-service,
//    net-fetch-broker, main-hook-runner, plugin-storage-store, host-self-updater,
//    remote-bridge-server, secrets-vault, trusted-asset-verifier
// ============================================================================

test('main runtime guards junctions, short writes, __proto__, cookies, storage proto, updater manifests, bridge Host/413, secrets, and Uint8Array sigs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0743', async (t) => {
  const dir = makeTempDir(t, 'extenra-main-');

  // 1. config-bridge short write returns ok: false
  const scopeFile = path.join(dir, 'cfg.json');
  fs.writeFileSync(scopeFile, '{}', 'utf8');
  const shortWriteRes = writeFileScopeSnapshot(scopeFile, '{"hello":"world"}', {
    fsImpl: {
      ...fs,
      writeSync: () => 0,
    },
  });
  assert.equal(shortWriteRes.ok, false);

  // 2. host-admin-service __proto__ safety
  const adminSvc = createHostAdminService({
    hostDataDir: dir,
    addonsDir: path.join(dir, 'addons'),
    pluginsRootDir: path.join(dir, 'plugins'),
    configJsonPath: path.join(dir, 'config.json'),
    trustPolicyPath: path.join(dir, 'trust.json'),
    remotePrefsPath: path.join(dir, 'remote-prefs.json'),
  });
  const protoRes = adminSvc.setRemoteAddonPreference('__proto__', true);
  assert.equal(protoRes.ok, false);

  // 3. net-fetch-broker pluginBinding pollution, set-cookie2 stripping, and 139-char requestId isolation
  const mockHttps = {
    request(_opts, cb) {
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.write = () => true;
      req.destroy = () => {};
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = { 'content-type': 'text/plain', 'set-cookie': 'a=1', 'set-cookie2': 'b=2' };
        cb(res);
        process.nextTick(() => {
          res.emit('data', Buffer.from('ok'));
          res.emit('end');
        });
      };
      return req;
    },
  };
  const broker = createNetFetchBroker({
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    httpsModule: mockHttps,
  });
  const bindingRes = await withPatchedProto(Object.prototype, 'allowUserApprovedHttps', { value: true }, () =>
    broker.fetchForPlugin(
      { pluginId: 'nb-p', trustLevel: 'restricted', httpsHosts: ['example.com'] },
      'https://blocked.example.com/',
      { method: 'GET', requestId: 'r'.repeat(139) }
    )
  );
  assert.equal(bindingRes.ok, false);
  assert.notEqual(bindingRes.reason, 'ERR_NET_INVALID_URL', 'must evaluate trust/host policy instead of failing URL shape');
  const okBroker = await broker.fetchForPlugin(
    { pluginId: 'nb-p', trustLevel: 'restricted', httpsHosts: ['example.com'] },
    'https://example.com/',
    { method: 'GET', requestId: 'x'.repeat(139) }
  );
  assert.equal(okBroker.ok, true, `expected mock broker request ok, got ${JSON.stringify(okBroker)}`);
  assert.equal(okBroker.headers['set-cookie'], undefined);
  assert.equal(okBroker.headers['set-cookie2'], undefined);

  // 4. plugin-storage-store ignores Object.prototype.exp
  const store = createPluginStorageStore({ storageDir: path.join(dir, 'store') });
  withPatchedProto(Object.prototype, 'exp', { value: 1 }, () => {
    const saved = store.writeBucket('p-store', '{"k1":{"v":"v1"}}');
    assert.equal(saved.ok, true);
    const loaded = store.readBucket('p-store');
    assert.equal(loaded.ok, true);
    assert.deepEqual({ ...loaded.data.k1 }, { v: 'v1', exp: null });
  });

  // 5. host-self-updater rejects missing version / empty package.json
  const emptyRt = path.join(dir, 'empty-rt');
  fs.mkdirSync(emptyRt, { recursive: true });
  fs.writeFileSync(path.join(emptyRt, 'package.json'), '{}', 'utf8');
  assert.equal(verifyDistRuntimeTreeIntegrity(emptyRt).ok, false);
  assert.equal(
    patchLoaderShimVersionAndRuntime('const x = 1;', { version: '', buildSha8: '12345678', runtimeEntryDir: emptyRt }).ok,
    false
  );

  // 6. remote-bridge-server concurrent start(), invalid Host ?, and 413 payload limit
  const rbsCfg = path.join(dir, 'rbs.json');
  const tok = 't'.repeat(40);
  fs.writeFileSync(rbsCfg, JSON.stringify({ enabled: true, port: 0, bindHost: '127.0.0.1', token: tok }), 'utf8');
  const rbs = createRemoteBridgeServer({ configPath: rbsCfg, httpModule: http });
  try {
    const [s1, s2] = await Promise.all([rbs.start(), rbs.start()]);
    assert.equal(s1.ok, true);
    assert.equal(s2.ok, true);
    assert.equal(s1.port, s2.port);
    const badHost = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: s1.port, path: '/api/status', headers: { Host: 'evil.example?' } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(badHost === 400 || badHost === 403, true, `Expected 400/403 for bad Host header, got ${badHost}`);
    const bigBodyBuf = Buffer.from(JSON.stringify({ data: 'a'.repeat(3 * 1024 * 1024) }), 'utf8');
    const tooBigStatus = await new Promise((resolve, reject) => {
      let settled = false;
      let statusCode = null;
      let offset = 0;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        fn(val);
      };
      const req = http.request(
        {
          host: '127.0.0.1',
          port: s1.port,
          method: 'POST',
          path: '/api/plugins/p/storage',
          headers: {
            Authorization: `Bearer ${tok}`,
            'Content-Type': 'application/json',
            'Content-Length': bigBodyBuf.length,
          },
        },
        (res) => {
          statusCode = res.statusCode;
          res.resume();
          res.on('error', (err) => {
            if (err && (err.code === 'ECONNRESET' || err.code === 'EPIPE') && statusCode !== null) {
              done(resolve, statusCode);
              return;
            }
            done(reject, err);
          });
          res.on('end', () => done(resolve, res.statusCode));
          res.on('close', () => done(resolve, statusCode));
        }
      );
      req.on('error', (err) => {
        if (err && (err.code === 'ECONNRESET' || err.code === 'EPIPE') && (statusCode !== null || settled)) {
          if (!settled) done(resolve, statusCode);
          return;
        }
        done(reject, err);
      });
      const writeNext = () => {
        if (settled || statusCode !== null || req.destroyed) return;
        while (offset < bigBodyBuf.length) {
          const end = Math.min(offset + 65536, bigBodyBuf.length);
          const ok = req.write(bigBodyBuf.subarray(offset, end));
          offset = end;
          if (!ok) {
            req.once('drain', writeNext);
            return;
          }
        }
        req.end();
      };
      writeNext();
    });
    assert.equal(tooBigStatus, 413);
  } finally {
    await rbs.dispose();
  }

  // 7. secrets-vault rejects corrupted plugins array
  const vaultPath = path.join(dir, 'vault.json');
  fs.writeFileSync(vaultPath, JSON.stringify({ schemaVersion: 1, plugins: [] }), 'utf8');
  const vault = createSecretsVault({
    vaultPath,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
  });
  assert.equal(vault.hasSecret('p1', { keys: ['K'] }, 'K').ok, false);

  // 8. trusted-asset-verifier accepts Uint8Array
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const bytes = new Uint8Array(Buffer.from('payload', 'utf8'));
  const sig = new Uint8Array(crypto.sign(null, bytes, privateKey));
  assert.equal(verifyEd25519Signature(bytes, sig, pem), true);

  // 9. main-hook-runner cleans up late rejected disposer safely
  const mhrDiags = [];
  const mhrRoot = path.join(dir, 'mhr');
  const mhrPluginDir = path.join(mhrRoot, 'mhr-p');
  fs.mkdirSync(mhrPluginDir, { recursive: true });
  const hookPath = path.join(mhrPluginDir, 'hook.js');
  fs.writeFileSync(
    hookPath,
    "'use strict';\nmodule.exports = { activate() {}, dispose() { return new Promise((_, rej) => setTimeout(() => rej(new Error('late-dispose-boom')), 5)); } };\n",
    'utf8'
  );
  const runner = createMainHookRunner({
    pluginsRootDir: mhrRoot,
    strictTrustPolicy: false,
    mainHookTimeoutMs: 100,
    recordDiag: (_l, c) => mhrDiags.push(c),
  });
  await runner.reconcile(
    [
      {
        pluginId: 'mhr-p',
        manifest: {
          schemaVersion: 4,
          pluginId: 'mhr-p',
          displayName: 'MHR P',
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['main'],
          entry: { mainHookScript: 'hook.js' },
        },
        resolvedEntries: { mainHookScript: hookPath },
      },
    ],
    {}
  );
  assert.deepEqual(runner.getActivePluginIds(), ['mhr-p']);
  await runner.disposeAll();
  assert.equal(runner.getActivePluginIds().length, 0);
  assert.equal(mhrDiags.includes('MAIN_HOOK_DISPOSE_ERR'), true, `Expected MAIN_HOOK_DISPOSE_ERR, got ${JSON.stringify(mhrDiags)}`);

  // 10. github-addon-installer rejects junction/symlink targetDir
  await t.test('rejects symlink/junction targetDir', async (st) => {
    const realTarget = path.join(dir, 'real-target');
    const stagedDir = path.join(dir, 'staged-target');
    const pluginsRoot = path.join(dir, 'gh-plugins');
    const linkTarget = path.join(pluginsRoot, 'j-addon');
    fs.mkdirSync(realTarget, { recursive: true });
    fs.mkdirSync(stagedDir, { recursive: true });
    fs.mkdirSync(pluginsRoot, { recursive: true });
    fs.writeFileSync(path.join(stagedDir, 'index.js'), "'use strict';\n", 'utf8');
    try {
      fs.symlinkSync(realTarget, linkTarget, 'junction');
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        st.skip(`Junction/symlink unavailable (${err.code})`);
        return;
      }
      throw err;
    }
    await assert.rejects(() => syncPluginDirectoryPreservingData(stagedDir, linkTarget), /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/);
    assert.equal(typeof installAddonFromGitHub, 'function');
  });
}));

// ============================================================================
// 5. Remote Web: dom-guard, remote-host-transport, remote-host-bridge
// ============================================================================

test('remote-web blocks javascript variants in href/srcset/ping and prevents GM/navigator prototype pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0744', async () => {
  const { doc } = makeFakeDom();
  const variants = [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    '  javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'java\rscript:alert(1)',
    '\u0000javascript:alert(1)',
    '\u00a0javascript:alert(1)',
  ];
  for (const v of variants) {
    assert.throws(() => domGuard.createElementSafe(doc, 'a', { href: v }), /Forbidden URL scheme/);
    assert.throws(() => domGuard.createElementSafe(doc, 'img', { srcset: v }), /Forbidden URL scheme/);
    assert.throws(() => domGuard.createElementSafe(doc, 'a', { ping: v }), /Forbidden URL scheme/);
  }

  let gmProtoCalled = false;
  await withPatchedProto(Object.prototype, 'GM_xmlhttpRequest', { value: () => { gmProtoCalled = true; throw new Error('polluted'); } }, async () => {
    let fetchCalled = false;
    const tr = createRemoteHostTransport({
      win: { location: { origin: 'https://remote.example' } },
      fetchFn: async () => {
        fetchCalled = true;
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ ok: true }) };
      },
    });
    const conn = await tr.connect({ baseUrl: 'https://127.0.0.1:18999', token: 't'.repeat(32) });
    assert.equal(gmProtoCalled, false, 'polluted Object.prototype.GM_xmlhttpRequest must never be invoked');
    assert.equal(conn.ok, true);
    assert.equal(fetchCalled, true);
  });

  let clipGetterCalled = false;
  let protoWriteCalled = false;
  await withPatchedProto(
    Object.prototype,
    'clipboard',
    {
      get() {
        clipGetterCalled = true;
        return { writeText: async () => { protoWriteCalled = true; } };
      },
    },
    async () => {
      const br = createRemoteHostBridge({ win: { location: { origin: 'https://remote.example' }, navigator: {} }, doc });
      const res = await br.port.writeClipboardText('hello');
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'ERR_CLIPBOARD_UNAVAILABLE');
      assert.equal(clipGetterCalled, false, 'polluted Object.prototype.clipboard must not be read');
      assert.equal(protoWriteCalled, false);
    }
  );
  let protoWriteTextCalled = false;
  await withPatchedProto(
    Object.prototype,
    'writeText',
    {
      value: async () => {
        protoWriteTextCalled = true;
      },
    },
    async () => {
      const br = createRemoteHostBridge({ win: { location: { origin: 'https://remote.example' }, navigator: { clipboard: {} } }, doc });
      const res = await br.port.writeClipboardText('hello');
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'ERR_CLIPBOARD_UNAVAILABLE');
      assert.equal(protoWriteTextCalled, false, 'polluted Object.prototype.writeText must not be invoked');
    }
  );
}));

// ============================================================================
// 6. Renderer: style-manager, promise-safe, context-v3, slot-manager,
//    toast-manager, ui-schema-renderer, settings-page-coordinator, theme-i18n
// ============================================================================

test('renderer guards image-set/image CSS, frozen proto then, nested headers, closed Light DOM, toast isTrusted, 10k list windowing, settings this binding, and {{en}} i18n', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0745', async () => {
  assert.equal(validateSafeCssText('.x { background: image-set("https://evil.example/a.png" 1x); }', { trustLevel: 'restricted' }).ok, false);
  assert.equal(validateSafeCssText('.x { background: image("https://evil.example/a.png"); }', { trustLevel: 'restricted' }).ok, false);

  const arr = Object.freeze([1, 2, 3]);
  await withPatchedProto(Array.prototype, 'then', { value: (r) => r('HIJACK') }, async () => {
    const val = await promiseSafe.makeResolvedPromise(arr);
    assert.deepEqual(Array.from(val), [1, 2, 3]);
  });

  const { doc, win, body } = makeFakeDom();
  const ti = createThemeAndI18n(doc, win, { defaultLocale: 'ko' });
  const ctx = createAddonContextV3({
    pluginMeta: {
      pluginId: 'ctx-p',
      displayName: 'Ctx',
      trustLevel: 'restricted',
      permissions: { net: { httpsHosts: ['example.com'] } },
    },
    pluginId: 'ctx-p',
    trustLevel: 'restricted',
    assertActive: () => {},
    addDisposer: () => {},
    themeAndI18n: ti,
    hostBridge: {
      netFetch: () => ({
        ok: true,
        status: 200,
        headers: { nested: { marker: 'ok' } },
        bodyText: 'ok',
      }),
    },
    storageV3: { createPluginStorage: () => ({ get: async () => null, set: async () => ({ ok: true }) }) },
  });
  await withPatchedProto(Object.prototype, 'then', { value: (r) => r('NESTED_HIJACK') }, async () => {
    const netRes = await ctx.net.fetch('https://example.com/', { method: 'GET' });
    assert.equal(netRes.ok, true);
    const awaitedNested = await netRes.headers.nested;
    assert.equal(awaitedNested.marker, 'ok', 'nested response header object must shadow polluted Object.prototype.then');
  });

  const sm = createSlotManager(doc, {
    styleManager: { registerShadowRoot() {}, unregisterShadowRoot() {} },
  });
  assert.throws(
    () =>
      sm.mountSlot(
        { pluginId: 'sl-p', trustLevel: 'restricted', uiSlots: [{ slotId: 'a:b', slot: 'panel', shadow: true }] },
        'a:b',
        { container: body, shadow: false }
      ),
    /ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN/
  );

  const closedToastShadows = new WeakMap();
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreateElement(tag);
    const origAttach = el.attachShadow.bind(el);
    el.attachShadow = (init) => {
      const sr = origAttach(init);
      closedToastShadows.set(el, sr);
      return sr;
    };
    return el;
  };
  const tm = createToastAndDialogManager(doc, win, {});
  const tHandle = tm.showToast({ pluginId: 'tm-p', displayName: 'TM' }, { message: 'Hi', durationMs: 5000 });
  assert.equal(typeof tHandle.dismiss, 'function');
  const toastHostEl = body.children.find((c) => c.getAttribute('data-addon-host-toast-root') === '1');
  const toastSr = closedToastShadows.get(toastHostEl);
  assert.ok(toastSr && toastHostEl.shadowRoot === null, 'toast host must use closed Shadow DOM');
  const closeBtn = toastSr.querySelector('button');
  assert.ok(closeBtn, 'expected toast close button');
  closeBtn.dispatchEvent({ type: 'click', isTrusted: false, target: closeBtn, currentTarget: closeBtn });
  assert.equal(tm.listToastSnapshots().length, 1, 'untrusted click must not dismiss toast');
  for (let i = 0; i < 20; i += 1) {
    tm.showToast({ pluginId: 'tm-p', displayName: 'TM' }, { message: `M${i}`, durationMs: 5000 });
  }
  assert.equal(tm.listToastSnapshots().length, 5, 'visible toast stack must be capped at 5');
  tm.dispose();

  const items10k = Array.from({ length: 10000 }, (_, i) => ({ id: `i${i}`, label: `Item ${i}` }));
  const listHost = doc.createElement('div');
  const ctrl = createSchemaUiController(doc, listHost, {
    tree: { type: 'list', id: 'big', items: items10k },
    state: { n: null },
  });
  assert.ok(listHost.querySelectorAll('li').length <= 500, '10k list must be windowed');
  ctrl.dispose();

  const spc = createSettingsPageCoordinator();
  let gotThis = null;
  const spec = {
    id: 'main',
    title: 'Main',
    marker: 42,
    getSchema() { gotThis = this; return { type: 'text', text: 'ok' }; },
  };
  const reg = spc.registerSettingsPage({ pluginId: 'p1', displayName: 'P1' }, spec);
  let mountedCfg = null;
  spc.setInlineHost({
    canMountInline: () => true,
    mountInlinePage(cfg) {
      mountedCfg = cfg;
      cfg.spec.getSchema();
      return { dispose() {} };
    },
  });
  reg.open();
  assert.ok(mountedCfg, 'Expected inlineHost.mountInlinePage to be called');
  assert.equal(gotThis, spec, 'Expected getSchema to keep spec as `this`');

  ti.setLocale('ko');
  const msg = ti.t('{{en}}', { en: '{{en}}', ko: '안녕' });
  assert.equal(msg, '안녕');
  ti.dispose();
}));
