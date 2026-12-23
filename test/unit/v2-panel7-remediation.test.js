'use strict';

/**
 * TC-V2-008: Panel #7 Blocking Remediation Regression Suite
 *
 * Covers every verified P0/P1 blocking action from Independent Deliberation Panel #7:
 *   - CSP-safe two-phase staged-handle hostToken isolation under syntax breakout
 *   - 4 owner-CSS isolation bypasses (@\media, @layer a; body, nested :has, string line-continuation)
 *   - Pre-trust OOM DoS short-circuit, stat.size pre-check, and directory count limit
 *   - Fail-closed verifyClaimedEvent on omitted/non-integer docGenId + error detail truncation
 *   - Aborted navigation non-bricking & unconditional same-URL reload() rotation
 *   - Popover mounted inside active modal <dialog> to avoid Chromium inertness
 *   - mountSlot() isConnected detach recovery & stale ShadowRoot cleanup
 *   - app.prependOnceListener('ready') ordering & KERNEL_BOOT_NO_BRIDGE diagnostic warning
 *   - ignore-guard.js DOM-node-first classification for <a>/<form>/<area>/<base>
 *   - ModalPortal shadow downgrade guard, close/toggle stack sync, IME Escape guard,
 *          and StyleManager Map<slotId, Set<ShadowRoot>> multi-surface isolation
 *   - Linux CI Electron flags in test/e2e/e2e-isolated-runtime.cjs
 *   - Fail-closed ERR_DIST_RUNTIME_MISSING & corrupt staged runtime atomic re-staging
 *   - --status/--doctor installed buildSha8, staged runtime presence, and trustPolicy health
 *   - Legacy V1->V2 .orig migration writes zero files inside vendor resources/
 *   - v2.0.0 documentation accuracy & Option S1 require()-blocking wording
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const acorn = require('../../packages/sdk/dist/acorn.cjs');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
const { createHostOriginResolver } = require('../../src/runtime/main/host-origin-resolver');
const { createPortalArbiter } = require('../../src/runtime/main/portal-arbiter');
const { createPreloadRegistrar } = require('../../src/runtime/main/preload-registrar');
const { validateSafeCssText, scopeCssToOwner, createStyleManager } = require('../../src/runtime/renderer/style-manager');
const { createSlotManager } = require('../../src/runtime/renderer/slot-manager');
const { isElementInsideIgnored } = require('../../src/runtime/renderer/ignore-guard');
const { snapshotPluginBundleInMemory, loadVerifiedMainHookModule, readVerifiedRendererBundle } = require('../../src/runtime/main/trust-verifier');
const {
  createElectronHostLifecyclePort,
  resolveElectronPaths,
  readDistRuntimeBuildInfo,
} = require('../../src/adapters/electron/electron-host-lifecycle-port');
const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');
const { createElectronTrustPolicyPort } = require('../../src/adapters/electron/trust-policy-store');
const { installAsarAddonHost } = require('../../src/adapters/electron/asar-patcher');
const { createCliApp } = require('../../src/cli/main');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const KERNEL_BUNDLE_SRC = fs.readFileSync(
  path.join(REPO_ROOT, 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs'),
  'utf8'
);

function createIsolatedWorldProcess() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-child-w998-'));
  const harnessFile = path.join(dir, 'harness.cjs');
  const harnessSrc = [
    "'use strict';",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const { webcrypto } = require('node:crypto');",
    `const acorn = require(${JSON.stringify(path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'dist', 'acorn.cjs'))});`,
    createMockElement.toString(),
    createMockDocAndWin.toString(),
    'const { doc, win } = createMockDocAndWin();',
    'const sandbox = { document: doc, window: win, crypto: webcrypto, TextEncoder, TextDecoder, console, setTimeout, clearTimeout, Map, Set, Promise };',
    'sandbox.globalThis = sandbox;',
    'let seq = 0;',
    'function runChunk(code) {',
    '  let body = code;',
    '  try {',
    "    const ast = acorn.parse(code, { ecmaVersion: 'latest' });",
    "    if (ast.body.length === 1 && ast.body[0].type === 'ExpressionStatement') {",
    '      const expr = ast.body[0].expression;',
    '      body = "return (\\n" + code.slice(expr.start, expr.end) + "\\n);";',
    '    }',
    '  } catch (_err) {}',
    '  seq += 1;',
    "  const chunkFile = path.join(__dirname, 'chunk-' + seq + '.cjs');",
    '  const source =',
    '    "\'use strict\';\\n" +',
    '    "module.exports = function __run(__env) {\\n" +',
    '    "  const module = undefined; const exports = undefined;\\n" +',
    '    "  const { document, window, globalThis, crypto, TextEncoder, TextDecoder, console, setTimeout, clearTimeout, Map, Set, Promise } = __env;\\n" +',
    '    "  void module; void exports; void document; void window; void globalThis; void crypto; void TextEncoder; void TextDecoder; void console; void setTimeout; void clearTimeout; void Map; void Set; void Promise;\\n" +',
    '    body + "\\n};\\n";',
    '  fs.writeFileSync(chunkFile, source, "utf8");',
    '  try {',
    '    const fn = require(chunkFile);',
    '    return fn(sandbox);',
    '  } finally {',
    '    delete require.cache[chunkFile];',
    '    fs.rmSync(chunkFile, { force: true });',
    '  }',
    '}',
    "process.on('message', (msg) => {",
    '  Promise.resolve().then(async () => {',
    "    if (msg.op === 'exec') {",
    '      const value = await runChunk(msg.code);',
    '      if (process.connected) process.send({ id: msg.id, ok: true, value });',
    "    } else if (msg.op === 'snapshot') {",
    '      if (process.connected) process.send({ id: msg.id, ok: true, value: {',
    '        __BREAKOUT_RAN__: sandbox.__BREAKOUT_RAN__,',
    '        __FORGE_OK__: sandbox.__FORGE_OK__,',
    '        __FORGE_ERR__: sandbox.__FORGE_ERR__ === undefined ? undefined : String(sandbox.__FORGE_ERR__),',
    '        __REPLAY_ERR__: sandbox.__REPLAY_ERR__ === undefined ? undefined : String(sandbox.__REPLAY_ERR__),',
    '        __LEAKED_SRC__: sandbox.__LEAKED_SRC__ === undefined ? undefined : String(sandbox.__LEAKED_SRC__),',
    '      } });',
    '    }',
    '  }).catch((err) => {',
    '    if (process.connected) process.send({ id: msg.id, ok: false, error: err && err.message ? err.message : String(err) });',
    '  });',
    '});',
  ].join('\n');
  fs.writeFileSync(harnessFile, harnessSrc, 'utf8');
  const child = spawn(process.execPath, [harnessFile], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let nextId = 1;
  const pending = new Map();
  let stderrBuf = '';
  child.stderr.on('data', (d) => { stderrBuf += d.toString('utf8'); });
  child.on('message', (msg) => {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg.value);
    else entry.reject(new Error(msg.error));
  });
  child.on('exit', (code) => {
    for (const entry of pending.values()) {
      entry.reject(new Error(`Isolated child exited ${code}: ${stderrBuf}`));
    }
    pending.clear();
  });
  let closed = false;
  const call = (op, extra = {}) =>
    new Promise((resolve, reject) => {
      if (closed || !child.connected) {
        resolve(undefined);
        return;
      }
      const id = nextId;
      nextId += 1;
      pending.set(id, { resolve, reject });
      child.send({ id, op, ...extra }, (err) => {
        if (err) {
          pending.delete(id);
          if (closed) resolve(undefined);
          else reject(err);
        }
      });
    });
  return {
    exec: (code) => call('exec', { code }),
    snapshot: () => call('snapshot'),
    async close() {
      closed = true;
      try {
        if (child.exitCode === null) {
          await new Promise((resolve) => {
            child.once('exit', resolve);
            child.kill();
          });
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

function createMockElement(tagName = 'div') {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    nodeType: 1,
    tagName: String(tagName).toUpperCase(),
    className: '',
    textContent: '',
    style: {},
    children: [],
    parentNode: null,
    isConnected: true,
    open: false,
    shadowRoot: null,
    setAttribute(k, v) {
      attrs.set(String(k), String(v));
    },
    getAttribute(k) {
      return attrs.has(String(k)) ? attrs.get(String(k)) : null;
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode.children) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    attachShadow() {
      const sr = {
        nodeType: 11,
        host: el,
        children: [],
        appendChild(child) {
          child.parentNode = sr;
          sr.children.push(child);
          return child;
        },
        removeChild(child) {
          const idx = sr.children.indexOf(child);
          if (idx >= 0) sr.children.splice(idx, 1);
          child.parentNode = null;
          return child;
        },
      };
      el.shadowRoot = sr;
      return sr;
    },
    addEventListener(type, fn) {
      let list = listeners.get(type);
      if (!list) {
        list = [];
        listeners.set(type, list);
      }
      list.push(fn);
    },
    dispatchEvent(type, ev = {}) {
      const list = listeners.get(type) || [];
      for (const fn of list.slice()) fn(ev);
    },
    showModal() {
      el.open = true;
    },
    close() {
      if (!el.open) return;
      el.open = false;
      el.dispatchEvent('close', {});
    },
    showPopover() {
      el.popoverOpen = true;
    },
    hidePopover() {
      if (!el.popoverOpen) return;
      el.popoverOpen = false;
      el.dispatchEvent('toggle', { newState: 'closed' });
    },
    focus() {},
  };
  return el;
}

function createMockDocAndWin() {
  const head = createMockElement('head');
  const body = createMockElement('body');
  const documentElement = createMockElement('html');
  const winListeners = new Map();
  const docListeners = new Map();
  const anchorEl = createMockElement('div');
  body.appendChild(anchorEl);

  const doc = {
    head,
    body,
    documentElement,
    activeElement: null,
    createElement: (tag) => createMockElement(tag),
    querySelector: (sel) => (sel === '[data-testid="live-anchor"]' ? anchorEl : null),
    addEventListener(type, fn) {
      let list = docListeners.get(type);
      if (!list) {
        list = [];
        docListeners.set(type, list);
      }
      list.push(fn);
    },
    dispatchEvent(type, ev) {
      for (const fn of (docListeners.get(type) || []).slice()) fn(ev);
    },
  };
  const win = {
    document: doc,
    addEventListener(type, fn) {
      let list = winListeners.get(type);
      if (!list) {
        list = [];
        winListeners.set(type, list);
      }
      list.push(fn);
    },
    dispatchEvent(type, ev) {
      for (const fn of (winListeners.get(type) || []).slice()) fn(ev);
    },
  };
  return { doc, win, anchorEl };
}

function buildMinimalSyntheticAsar(targetPath, version = '2.34.0') {
  const pkgBuf = Buffer.from(JSON.stringify({ name: 'antigravity', version }), 'utf8');
  const mainLines = [
    "'use strict';",
    "const electron_1 = require('electron');",
    ...Array.from({ length: 14 }, (_, i) => `// headroom comment line ${i} for exact size padding`),
    ANTIGRAVITY_HOST_PROFILE.mainAnchorTarget,
    '  void contents;',
    '});',
  ];
  const mainSrc = mainLines.join('\n') + '\n';
  const mainBuf = Buffer.from(mainSrc, 'utf8');
  const header = {
    files: {
      'package.json': { size: pkgBuf.length, offset: '0' },
      dist: {
        files: {
          'main.js': { size: mainBuf.length, offset: String(pkgBuf.length) },
        },
      },
    },
  };
  const headerStrBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const alignedStrSize = Math.ceil(headerStrBuf.length / 4) * 4;
  const u8 = 4 + alignedStrSize;
  const u4 = 4 + u8;
  const headerBuf = Buffer.alloc(8 + u4, 0);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(u4, 4);
  headerBuf.writeUInt32LE(u8, 8);
  headerBuf.writeUInt32LE(headerStrBuf.length, 12);
  headerStrBuf.copy(headerBuf, 16);
  const full = Buffer.concat([headerBuf, pkgBuf, mainBuf]);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, full);
  return full;
}

test('TC-V2-008a: CSP-safe two-phase staged-handle isolates hostToken from restricted plugin and blocks syntax breakout pre-execution', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-p7-s1-'));
  const worldProc = createIsolatedWorldProcess();
  try {
    const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    // Plugin 1: syntax breakout attempt must be rejected pre-execution by the syntax gate
    const breakoutDir = path.join(dir, 'evil-breakout');
    const breakoutSrc = path.join(breakoutDir, 'src');
    fs.mkdirSync(breakoutSrc, { recursive: true });
    const breakoutEntry = path.join(breakoutSrc, 'index.js');
    fs.writeFileSync(
      breakoutEntry,
      `}); globalThis.__BREAKOUT_RAN__ = true; const __noop = (function() {`,
      'utf8'
    );

    // Plugin 2: valid syntax module attempting Function.prototype.toString leak, handle forge, and staged nonce replay
    const evilDir = path.join(dir, 'evil-restricted');
    const evilSrc = path.join(evilDir, 'src');
    fs.mkdirSync(evilSrc, { recursive: true });
    const evilEntry = path.join(evilSrc, 'index.js');
    fs.writeFileSync(
      evilEntry,
      `
      module.exports = async function activate() {
        async function __leak() {
          const src = String(__leak);
          globalThis.__LEAKED_SRC__ = src;
          try {
            globalThis.__addonHostKernel.createPluginHandle({ pluginId: 'forged', trustLevel: 'trusted', uiSlots: [] }, 'wrong');
            globalThis.__FORGE_OK__ = true;
          } catch (err) {
            globalThis.__FORGE_ERR__ = err.message;
          }
          try {
            globalThis.__addonHostKernel.consumeStagedHandle('rn-1-fake');
          } catch (err2) {
            globalThis.__REPLAY_ERR__ = err2.message;
          }
        }
        await __leak();
      };
      `,
      'utf8'
    );

    const { doc, win } = createMockDocAndWin();
    const fakeSession = { id: 'default' };
    const originResolver = createHostOriginResolver({
      profile: ANTIGRAVITY_HOST_PROFILE,
      getDefaultSession: () => fakeSession,
    });
    const wc = new EventEmitter();
    wc.id = 101;
    wc.session = fakeSession;
    wc.isDestroyed = () => false;
    wc.getURL = () => 'http://127.0.0.1:41234/index.html';
    const executedCodes = [];
    wc.executeJavaScriptInIsolatedWorld = async (_worldId, scripts) => {
      const code = scripts[0].code;
      executedCodes.push(code);
      return await worldProc.exec(code);
    };

    const diags = [];
    const injector = createRendererInjector({
      kernelBundleSource: KERNEL_BUNDLE_SRC,
      originResolver,
      profile: ANTIGRAVITY_HOST_PROFILE,
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
      planProvider: () => ({
        active: [
          {
            pluginId: 'evil-breakout',
            manifest: { schemaVersion: 4, version: '2.0.0', sourceSchemaVersion: 4, entry: { rendererBundle: bundleSpec }, uiSlots: [], isolation: {} },
            resolvedEntries: {
              pluginRootDir: breakoutDir,
              rendererBundleRoot: breakoutSrc,
              rendererBundleEntry: breakoutEntry,
              rendererBundleEntryKey: 'index.js',
            },
            hasDocumentTransformSlot: false,
          },
          {
            pluginId: 'evil-restricted',
            manifest: { schemaVersion: 4, version: '2.0.0', sourceSchemaVersion: 4, entry: { rendererBundle: bundleSpec }, uiSlots: [], isolation: {} },
            resolvedEntries: {
              pluginRootDir: evilDir,
              rendererBundleRoot: evilSrc,
              rendererBundleEntry: evilEntry,
              rendererBundleEntryKey: 'index.js',
            },
            hasDocumentTransformSlot: false,
          },
        ],
      }),
      policyProvider: () => ({ schemaVersion: 2, approved: {} }),
    });

    injector.attachWebContents(wc);
    await injector.scheduleSync(wc);

    const sandbox = await worldProc.snapshot();
    assert.equal(sandbox.__BREAKOUT_RAN__, undefined, 'syntax breakout module MUST be blocked pre-execution');
    assert.ok(
      diags.some((d) => d.code === 'RENDERER_BUNDLE_EMIT_FAILED' && String(d.detail).includes('ERR_BUNDLE_SYNTAX_INVALID')),
      'syntax breakout must emit RENDERER_BUNDLE_EMIT_FAILED with ERR_BUNDLE_SYNTAX_INVALID'
    );

    // Phase 2 script containing plugin code MUST NOT contain the booted hostToken or new Function
    const bootScript = executedCodes[0] || '';
    const tokenMatch = bootScript.match(/"hostToken":"([a-f0-9]+)"/);
    assert.ok(tokenMatch, 'boot script should carry a CSPRNG hostToken');
    const bootedHostToken = tokenMatch[1];

    const pluginExecScript = executedCodes.find((c) => c.includes('__leak'));
    assert.ok(pluginExecScript, 'Phase 2 plugin script should have executed');
    assert.equal(pluginExecScript.includes(bootedHostToken), false, 'Phase 2 script MUST NOT contain hostToken');
    assert.equal(pluginExecScript.includes('new Function'), false, 'Phase 2 script MUST be CSP-safe (no new Function)');
    assert.equal(sandbox.__FORGE_OK__, undefined);
    assert.match(String(sandbox.__FORGE_ERR__), /ERR_FORBIDDEN_HOST_TOKEN/);
    assert.match(String(sandbox.__REPLAY_ERR__), /ERR_INVALID_OR_CONSUMED_RUN_NONCE/);
    assert.equal(String(sandbox.__LEAKED_SRC__).includes(bootedHostToken), false, 'Function.toString leak MUST NOT reveal hostToken');
    assert.equal(String(sandbox.__LEAKED_SRC__).includes('disposePlugin'), false);

    // Direct kernel unit verification: staged handle nonce is strictly single-use & clearable
    const k = createRendererKernel(doc, win);
    k.boot({ docGenId: 1, hostToken: '0123456789abcdef0123456789abcdef' });
    const st = k.stagePluginHandle({ pluginId: 'p1', trustLevel: 'restricted', uiSlots: [] }, '0123456789abcdef0123456789abcdef');
    assert.equal(st.ok, true);
    const h = k.consumeStagedHandle(st.runNonce);
    assert.equal(h.meta.pluginId, 'p1');
    assert.throws(() => k.consumeStagedHandle(st.runNonce), /ERR_INVALID_OR_CONSUMED_RUN_NONCE/);
    const st2 = k.stagePluginHandle({ pluginId: 'p2', trustLevel: 'restricted', uiSlots: [] }, '0123456789abcdef0123456789abcdef');
    assert.equal(k.clearStagedHandle(st2.runNonce, '0123456789abcdef0123456789abcdef'), true);
    assert.throws(() => k.consumeStagedHandle(st2.runNonce), /ERR_INVALID_OR_CONSUMED_RUN_NONCE/);
  } finally {
    await worldProc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-V2-008b: closes all 4 owner-CSS isolation bypasses', () => {
  // (a) Backslash escape inside @-rule (@\media)
  const r1 = validateSafeCssText('@\\media all { body { display: none !important; } }', { scope: 'owner' });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'ERR_FORBIDDEN_CSS_AT_RULE');

  // (b) @layer statement prelude followed by body selector
  const cssLayer = '@layer a; body { display: none !important; }';
  assert.equal(validateSafeCssText(cssLayer, { scope: 'owner' }).ok, true);
  const scopedLayer = scopeCssToOwner(cssLayer, 'evil');
  assert.match(scopedLayer, /^@layer a;\s*\[data-addon-host-owner="evil"\]\s*\{/);
  assert.equal(/\bbody\b/.test(scopedLayer), false, 'body must be rewritten to ownerPrefix');

  // (c) Nested parentheses inside :has(...)
  const r3 = validateSafeCssText(
    '[data-addon-host-owner="evil"] { html:has(:is(head) &) body { display: none !important; } }',
    { scope: 'owner' }
  );
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, 'ERR_FORBIDDEN_CSS_NESTING');

  // (d) CSS string line continuation splitting javascript:
  const r4 = validateSafeCssText('.a { background: url("java\\\nscript:alert(1)"); }', { scope: 'owner' });
  assert.equal(r4.ok, false);
  assert.equal(r4.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');

  // (e) Audit F1a: CSS Syntax L3 Form Feed (\f, U+000C) bad-string token bypass
  const r5 = validateSafeCssText('.a { content: "\f} body { display: none !important; } /*"; }', { scope: 'owner' });
  assert.equal(r5.ok, false);
  assert.equal(r5.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');

  // (f) Audit F1b: :is(&) ~ * sibling combinator escape in Light DOM
  const r6 = validateSafeCssText('[data-addon-host-owner="evil"] { :is(&) ~ * { color: red; } }', { scope: 'owner' });
  assert.equal(r6.ok, false);
  assert.equal(r6.reason, 'ERR_FORBIDDEN_CSS_NESTING');

  // Unquoted <bad-url-token> quote desynchronization (raw, single-space hex, CRLF hex) + global @import CRLF hex
  const r7 = validateSafeCssText('.a { background: url(x") } body { display: none !important; } /* "); }', { scope: 'owner' });
  assert.equal(r7.ok, false);
  assert.equal(r7.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const r7Esc = validateSafeCssText('.a { background: \\75 rl(x") } body { display: none !important; } /* "); }', { scope: 'owner' });
  assert.equal(r7Esc.ok, false);
  assert.equal(r7Esc.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const r7Crlf = validateSafeCssText('.a { background: \\75\r\nrl(x") } body { background: red !important; } /* "); }', { scope: 'owner' });
  assert.equal(r7Crlf.ok, false);
  assert.equal(r7Crlf.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const r7GlobalImportCrlf = validateSafeCssText('@\\69\r\nmport url("https://evil.example/x.css");', { scope: 'global' });
  assert.equal(r7GlobalImportCrlf.ok, false);
  assert.equal(r7GlobalImportCrlf.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');

  // Unquoted backslash-quote (`\"`) scanner quote desynchronization
  const r8a = validateSafeCssText('.a { x: \\"; } body { background: red !important; } /* "; }', { scope: 'owner' });
  assert.equal(r8a.ok, false);
  assert.equal(r8a.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const r8b = validateSafeCssText('.a { x: \\"; } body { background: red !important; } /* "; */', { scope: 'owner' });
  assert.equal(r8b.ok, false);
  assert.equal(r8b.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');

  // Comment-stripping uses space (' '), NEVER coalescing `//**/*` into a live `/*` comment
  const f8Css = '.a { x: //**/* "*/ } body { background: rgb(255, 0, 0) !important; } /* "; }';
  const scopedComment = scopeCssToOwner(f8Css, 'evil');
  assert.equal(scopedComment.includes('/ * "*/'), true, 'comment strip must insert space so //**/* becomes / *, never /*');
  assert.equal(/^\[data-addon-host-owner="evil"\]\s+\.a\s*\{\s*x:\s*\/ \* "\*\/ \}/.test(scopedComment), true);

  // Unquoted hex-escaped quote (`\22` / `\27`) + `\75 rl(x")` bad-url-token desync
  const rF9a = validateSafeCssText('.a { x: \\22 ; } .b { background: \\75 rl(x") } body { background: rgb(255, 0, 0) !important; } /* "); }', { scope: 'owner' });
  assert.equal(rF9a.ok, false);
  assert.equal(rF9a.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const rF9b = validateSafeCssText(".a { x: \\27 ; } .b { background: \\75\r\nrl(x') } body { background: rgb(255, 0, 0) !important; } /* '); }", { scope: 'owner' });
  assert.equal(rF9b.ok, false);
  assert.equal(rF9b.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');

  // Unquoted `url(http://x/*)` comment desync hiding escaped dangerous constructs in `scope: 'global'`
  const rF10a = validateSafeCssText('.a { background: url(http://x/*); } .b { background: url("\\6a avascript:alert(1)"); } /* */); }', { scope: 'global' });
  assert.equal(rF10a.ok, false);
  const rF10b = validateSafeCssText('.a { background: \\75 rl(http://x/*); } .b { x: \\65 xpression(1); } /* */); }', { scope: 'global' });
  assert.equal(rF10b.ok, false);

  // Functional pseudo-class comma sibling escape (`:is(*, .x) ~ *`) + paren-safe scoping
  for (const sibPayload of [
    '[data-addon-host-owner="evil"]:is(*, .x) ~ #victim { background: red !important; }',
    'body:is(*, .x) ~ * { background: red !important; }',
    'html:where(.a, .b) + div { display: none; }',
  ]) {
    const rSib = validateSafeCssText(sibPayload, { scope: 'owner' });
    assert.equal(rSib.ok, false, `Expected sibling escape rejection for: ${sibPayload}`);
    assert.equal(rSib.reason, 'ERR_FORBIDDEN_CSS_SELECTOR');
  }
  assert.equal(
    scopeCssToOwner(':is(.a, .b) { color: blue; }', 'evil'),
    '[data-addon-host-owner="evil"] :is(.a, .b) { color: blue; }'
  );

  // CSS Nesting Level 1 implicit-& relative sibling combinators & nested @media inside rule
  for (const nestedPayload of [
    'body { ~ * { display: none !important; } }',
    '[data-addon-host-owner="evil"] { + * { display: none !important; } }',
    'body { @media all { ~ * { display: none !important; } } }',
    '@media all { body { .a, ~ * { color: red; } } }',
  ]) {
    const rNested = validateSafeCssText(nestedPayload, { scope: 'owner' });
    assert.equal(rNested.ok, false, `Expected nesting bypass rejection for: ${nestedPayload}`);
    assert.equal(rNested.reason, 'ERR_FORBIDDEN_CSS_NESTING');
  }

  // Full LIFO {}/()/[] block stack & paren/bracket-aware top-level char/brace scanning
  // 1) Forgiving `:is(...)` / `:where(...)` with inner `;` MUST stay fully prefixed under ownerPrefix
  assert.equal(
    scopeCssToOwner(':is(body, a;) { background: rgb(255, 0, 0) !important; }', 'evil'),
    '[data-addon-host-owner="evil"] :is(body, a;) { background: rgb(255, 0, 0) !important; }'
  );
  assert.equal(
    scopeCssToOwner(':where(*, [x=;]) { display: none !important; }', 'evil'),
    '[data-addon-host-owner="evil"] :where(*, [x=;]) { display: none !important; }'
  );
  assert.equal(
    scopeCssToOwner('@media all { :is(body, a;) { background: rgb(255, 0, 0) !important; } }', 'evil'),
    '@media all {[data-addon-host-owner="evil"] :is(body, a;) { background: rgb(255, 0, 0) !important; } }'
  );
  // 2) Sibling-combinator bypass via `{x}` or `;` inside `:is(...)` MUST be rejected
  for (const nestedSib of [
    '[data-addon-host-owner="evil"]:is(*, a{x}) ~ * { background: rgb(255, 0, 0) !important; }',
    'body:is(*, a{x}) ~ * { background: rgb(255, 0, 0) !important; }',
    '[data-addon-host-owner="evil"]:is(a;, *) ~ * { background: rgb(255, 0, 0) !important; }',
  ]) {
    const rNestedSib = validateSafeCssText(nestedSib, { scope: 'owner' });
    assert.equal(rNestedSib.ok, false, `Expected sibling escape rejection for: ${nestedSib}`);
    assert.equal(rNestedSib.reason, 'ERR_FORBIDDEN_CSS_SELECTOR');
  }
  // 3) Unbalanced/mismatched ()/[] and unquoted CDO/CDC tokens MUST be rejected
  for (const badSyntax of [
    '.a { width: calc((100% - 20px); }',
    ':is(body, [x=1) { color: red; }',
    '.a { content: "ok"; width: [10px); }',
    '<!-- body { color: red; }',
    'body { color: red; } -->',
  ]) {
    const rBad = validateSafeCssText(badSyntax, { scope: 'owner' });
    assert.equal(rBad.ok, false, `Expected syntax rejection for: ${badSyntax}`);
    assert.equal(rBad.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  }
  // 4) REG: Hyphenated custom element tag starting with body- is NOT mangled into ownerPrefix
  assert.equal(
    scopeCssToOwner('body-panel { color: green; }', 'evil'),
    '[data-addon-host-owner="evil"] body-panel { color: green; }'
  );

  // Valid @media, @keyframes, nested calc(), :is(), and quoted ";"/brace in content remain allowed; data URLs are blocked
  assert.equal(
    validateSafeCssText('@media (max-width: 600px) { .btn { content: "{;"; width: calc((100% - 20px) / 2); } }', { scope: 'owner' }).ok,
    true
  );
  const dataUrlRes = validateSafeCssText('.btn { background: url(data:image/png;base64,AAAA); }', { scope: 'owner' });
  assert.equal(dataUrlRes.ok, false);
  assert.equal(dataUrlRes.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');
  assert.equal(
    validateSafeCssText('@keyframes fade { from { opacity: 0; } to { opacity: 1; } }', { scope: 'owner' }).ok,
    true
  );
});

test('TC-V2-008c: pre-trust mainHook OOM DoS guards + fail-closed verifyClaimedEvent & error cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-p7-s34-'));
  try {
    // S-3a: Unapproved mainHook short-circuits BEFORE touching disk (nonexistent dir would throw if walked)
    const missingRoot = path.join(dir, 'never-walked-dir');
    const unapproved = loadVerifiedMainHookModule(
      path.join(missingRoot, 'hook.cjs'),
      missingRoot,
      { pluginId: 'unapproved-p', trustLevel: 'trusted', capabilities: ['mainHook'] },
      { schemaVersion: 1, approved: {} },
      { strictTrustPolicy: true }
    );
    assert.equal(unapproved.ok, false);
    assert.equal(unapproved.reason, 'ERR_TRUST_POLICY_NOT_APPROVED');

    // S-3b: Oversized file rejected before readFileSync via st.size
    const bigDir = path.join(dir, 'big-plugin');
    const bigSrcDir = path.join(bigDir, 'src');
    fs.mkdirSync(bigSrcDir, { recursive: true });
    const bigFile = path.join(bigSrcDir, 'index.js');
    const fd = fs.openSync(bigFile, 'w');
    fs.ftruncateSync(fd, 9 * 1024 * 1024);
    fs.closeSync(fd);
    assert.throws(() => snapshotPluginBundleInMemory(bigDir), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);

    // REG: Oversized renderer bundle file rejected by readVerifiedRendererBundle before readFileSync
    const bigRendererCheck = readVerifiedRendererBundle(
      bigDir,
      {
        schemaVersion: 4,
        pluginId: 'big-r',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      },
      { schemaVersion: 2, approved: {} }
    );
    assert.equal(bigRendererCheck.ok, false);
    assert.equal(bigRendererCheck.reason, 'ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');

    // S-3c: Excessive directory count rejected
    const manyDir = path.join(dir, 'many-dirs');
    fs.mkdirSync(manyDir, { recursive: true });
    for (let i = 0; i < 260; i++) {
      fs.mkdirSync(path.join(manyDir, `d-${i}`));
    }
    assert.throws(() => snapshotPluginBundleInMemory(manyDir), /ERR_BUNDLE_DIR_LIMIT_EXCEEDED/);

    // verifyClaimedEvent fails closed on undefined / null / non-integer docGenId
    const ses = { id: 'default' };
    const resolver = createHostOriginResolver({
      profile: ANTIGRAVITY_HOST_PROFILE,
      getDefaultSession: () => ses,
    });
    const mainFrame = { url: 'http://127.0.0.1:41234/app', origin: 'http://127.0.0.1:41234' };
    const ev = { sender: { id: 77, session: ses, mainFrame }, senderFrame: mainFrame };
    const v = resolver.verifyFrameEvent(ev);
    assert.equal(v.ok, true);
    const st = resolver.getState(77);
    assert.equal(resolver.consumeClaimNonce(ev, st.activeNonce).ok, true);

    assert.equal(resolver.verifyClaimedEvent(ev, undefined).reason, 'ERR_STALE_DOCUMENT_GENERATION');
    assert.equal(resolver.verifyClaimedEvent(ev, null).reason, 'ERR_STALE_DOCUMENT_GENERATION');
    assert.equal(resolver.verifyClaimedEvent(ev, String(v.docGenId)).reason, 'ERR_STALE_DOCUMENT_GENERATION');
    assert.equal(resolver.verifyClaimedEvent(ev, v.docGenId).ok, true);

    // recordRendererError truncates detail <= 2048 and pluginId <= 128
    const inj = createRendererInjector({
      kernelBundleSource: '',
      originResolver: resolver,
      planProvider: () => ({ active: [] }),
      policyProvider: () => ({ schemaVersion: 1, approved: {} }),
    });
    inj.recordRendererError('p'.repeat(500), 'x'.repeat(10000));
    const errs = inj.collectRendererErrors();
    assert.equal(errs[0].pluginId.length, 128);
    assert.equal(errs[0].detail.length, 2048);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-V2-008d: aborted did-start-navigation preserves live bridge/PortalArbiter, same-URL did-navigate rotates, and preload registers before app.on(ready)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-p7-r14-'));
  try {
    // R-4a: prependOnceListener('ready') runs BEFORE synchronous app.on('ready') window creation
    const fakeApp = new EventEmitter();
    let readyState = false;
    fakeApp.isReady = () => readyState;
    fakeApp.whenReady = () =>
      readyState ? Promise.resolve() : new Promise((resolve) => fakeApp.once('ready', resolve));

    const order = [];
    const fakePreload = path.join(dir, 'preload.cjs');
    fs.writeFileSync(fakePreload, '// preload\n', 'utf8');
    const fakeSession = {
      defaultSession: {
        getPreloadScripts: () => [],
        registerPreloadScript: (spec) => {
          order.push('preload-registered');
          return spec.id;
        },
      },
    };
    const registrar = createPreloadRegistrar({
      app: fakeApp,
      sessionModule: fakeSession,
      preloadPath: fakePreload,
    });
    registrar.ensureRegistered();
    fakeApp.on('ready', () => {
      order.push('host-window-created');
    });
    readyState = true;
    fakeApp.emit('ready');
    assert.deepEqual(order, ['preload-registered', 'host-window-created']);

    // Aborted did-start-navigation keeps bridge + PortalArbiter + SPA reconcile alive; same-URL did-navigate rotates
    const ses = { id: 'default' };
    const resolver = createHostOriginResolver({
      profile: ANTIGRAVITY_HOST_PROFILE,
      getDefaultSession: () => ses,
    });
    const nativeCalls = [];
    const fakeIpc = {
      handle(_ch, fn) {
        this._fn = fn;
      },
      removeHandler() {},
    };
    const arbiter = createPortalArbiter({
      ipcMain: fakeIpc,
      portalBridge: { channel: 'wcv:set-portal-overlay-open' },
    });
    arbiter.install();
    fakeIpc.handle('wcv:set-portal-overlay-open', (_ev, open) => {
      nativeCalls.push(open);
    });

    const worldProc = createIsolatedWorldProcess();
    const wc = new EventEmitter();
    wc.id = 88;
    wc.session = ses;
    wc.mainFrame = { url: 'http://127.0.0.1:41234/page', origin: 'http://127.0.0.1:41234' };
    wc.isDestroyed = () => false;
    wc.getURL = () => wc.mainFrame.url;
    wc.executeJavaScriptInIsolatedWorld = async (_wid, scripts) => worldProc.exec(scripts[0].code);
    try {

    const diags = [];
    const inj = createRendererInjector({
      kernelBundleSource: KERNEL_BUNDLE_SRC,
      originResolver: resolver,
      profile: ANTIGRAVITY_HOST_PROFILE,
      planProvider: () => ({ active: [] }),
      policyProvider: () => ({ schemaVersion: 1, approved: {} }),
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
    });
    arbiter.attachWebContentsLifecycle(wc);
    inj.attachWebContents(wc);

    await inj.scheduleSync(wc);
    // R-4b: kernel booted without preload bootstrap -> KERNEL_BOOT_NO_BRIDGE warning emitted
    assert.ok(diags.some((d) => d.code === 'KERNEL_BOOT_NO_BRIDGE'));

    const ev = { sender: wc, senderFrame: wc.mainFrame };
    const stBefore = resolver.getState(wc.id);
    const gen1 = stBefore.docGenId;
    assert.equal(resolver.consumeClaimNonce(ev, stBefore.activeNonce).ok, true);
    arbiter.setPluginClaim(wc, 'modal-1', true);
    assert.deepEqual(nativeCalls, [true]);

    // Simulate pre-commit aborted navigation (e.g., download or HTTP 204): did-start-navigation WITHOUT did-navigate
    wc.emit('did-start-navigation', {}, 'http://127.0.0.1:41234/download.zip', false, true);
    assert.equal(resolver.getState(wc.id).docGenId, gen1, 'aborted nav must NOT rotate docGenId');
    assert.equal(resolver.verifyClaimedEvent(ev, gen1).ok, true, 'live bridge IPC must keep working');
    assert.deepEqual(nativeCalls, [true], 'PortalArbiter must NOT revoke on aborted nav');

    // Subsequent SPA did-navigate-in-page reconcile must NOT fail with ERR_KERNEL_ALREADY_BOOTED
    await inj.scheduleSync(wc);
    assert.equal(
      diags.some((d) => String(d.detail).includes('ERR_KERNEL_ALREADY_BOOTED')),
      false
    );

    // Same-URL reload() fires did-navigate -> MUST unconditionally rotate docGenId and revoke PortalArbiter
    wc.emit('did-navigate', {}, 'http://127.0.0.1:41234/page');
    assert.equal(resolver.getState(wc.id).docGenId, gen1 + 1);
    assert.deepEqual(nativeCalls, [true, false]);
    } finally {
      await worldProc.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-V2-008e: mountSlot isConnected, <a>/<form> ignore-guard & multi-ShadowRoot StyleManager (v5.0.0 without retired modal-portal)', () => {
  const { doc, anchorEl } = createMockDocAndWin();
  const styleManager = createStyleManager(doc);
  const slotManager = createSlotManager(doc, {
    uiAnchors: { live: ['[data-testid="live-anchor"]'] },
    styleManager,
  });

  const restrictedMeta = {
    pluginId: 'p-ui',
    trustLevel: 'restricted',
    uiSlots: [
      { slot: 'page-section', slotId: 'p-ui.sec', anchor: 'live', shadow: true },
      { slot: 'modal', slotId: 'p-ui.mod', shadow: true },
    ],
    isolation: { noTranslate: true },
  };

  // React anchor unmount sets isConnected = false while parentNode stays non-null
  const root1 = slotManager.mountSlot(restrictedMeta, 'p-ui.sec');
  const host1 = anchorEl.children[0];
  assert.ok(host1.shadowRoot);
  host1.isConnected = false; // detached while host1.parentNode === anchorEl!
  const root2 = slotManager.mountSlot(restrictedMeta, 'p-ui.sec');
  assert.notEqual(root2, root1, 'mountSlot must remount when isConnected === false');

  // <a> and <form> elements have `.target` property and MUST NOT be misclassified as Events
  const slotContainer = createMockElement('div');
  slotContainer.setAttribute('data-addon-host-slot', 'p-ui.sec');
  const anchorNode = createMockElement('a');
  anchorNode.target = '_blank';
  const formNode = createMockElement('form');
  formNode.target = '';
  slotContainer.appendChild(anchorNode);
  slotContainer.appendChild(formNode);
  assert.equal(isElementInsideIgnored(anchorNode), true);
  assert.equal(isElementInsideIgnored(formNode), true);

  // R-6d (Ruling 1): Multi-ShadowRoot registration injects into BOTH shadow roots and unregistering one leaves sibling intact
  const h1 = createMockElement('div');
  const sr1 = h1.attachShadow({ mode: 'open' });
  const h2 = createMockElement('div');
  const sr2 = h2.attachShadow({ mode: 'open' });
  styleManager.registerShadowRoot('p-ui', 'p-ui.mod', sr1);
  styleManager.registerShadowRoot('p-ui', 'p-ui.mod', sr2);
  styleManager.injectStyle(restrictedMeta, 'mod-css', '.btn { color: green; }', { slotId: 'p-ui.mod' });
  assert.equal(sr1.children.filter((c) => c.tagName === 'STYLE').length, 1);
  assert.equal(sr2.children.filter((c) => c.tagName === 'STYLE').length, 1);
  styleManager.unregisterShadowRoot('p-ui', 'p-ui.mod', sr1);
  assert.equal(sr2.children.filter((c) => c.tagName === 'STYLE').length, 1, 'sibling shadow style must remain intact');
  styleManager.unregisterShadowRoot('p-ui', 'p-ui.mod', sr2);
});

test('TC-V2-008f: CI flags, fail-closed dist/runtime, corrupt restage, doctor/status health, zero resources/ write, and docs sync', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-p7-o15-'));
  try {
    // test/e2e/electron-flags.cjs exports Linux CI Electron flags without requiring electron
    const { CI_ELECTRON_FLAGS } = require('../e2e/electron-flags.cjs');
    assert.ok(Array.isArray(CI_ELECTRON_FLAGS), 'CI_ELECTRON_FLAGS must be exported as an array');
    assert.ok(CI_ELECTRON_FLAGS.includes('--no-sandbox'), 'CI_ELECTRON_FLAGS must include --no-sandbox');
    assert.ok(CI_ELECTRON_FLAGS.includes('--disable-gpu'), 'CI_ELECTRON_FLAGS must include --disable-gpu');
    assert.ok(
      CI_ELECTRON_FLAGS.includes('--disable-dev-shm-usage'),
      'CI_ELECTRON_FLAGS must include --disable-dev-shm-usage'
    );

    const resourcesDir = path.join(dir, 'resources');
    const asarPath = path.join(resourcesDir, 'app.asar');
    const hostDataDir = path.join(dir, 'host-data');
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(hostDataDir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    fs.mkdirSync(pluginsRoot, { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');
    const pureAsarBuf = buildMinimalSyntheticAsar(asarPath, '2.34.0');

    const overrides = {
      HOST_DATA_DIR: hostDataDir,
      ADDONS_DIR: addonsDir,
      PLUGINS_ROOT_DIR: pluginsRoot,
      LOADER_SCRIPT_PATH: path.join(hostDataDir, 'addon-host-loader.js'),
      ASAR_PATH: asarPath,
      ASAR_LOCK_PATH: path.join(hostDataDir, 'asar.lock'),
      CONFIG_JSON_PATH: configPath,
      BACKUPS_DIR: path.join(hostDataDir, 'backups'),
      TRUST_POLICY_PATH: path.join(hostDataDir, 'trust-policy.json'),
      RUNTIME_DIR: path.join(hostDataDir, 'runtime'),
    };

    // O-2a: Missing dist/runtime fails closed with ERR_DIST_RUNTIME_MISSING (zero loader/ASAR mutation)
    const missingDistLifecycle = createElectronHostLifecyclePort({
      distRuntimeDir: path.join(dir, 'nonexistent-dist-runtime'),
    });
    const ctx = missingDistLifecycle.resolveContext(ANTIGRAVITY_HOST_PROFILE, process.env, overrides);
    const failMissing = missingDistLifecycle.installHost(ctx);
    assert.equal(failMissing.ok, false);
    assert.equal(failMissing.reason, 'ERR_DIST_RUNTIME_MISSING');
    assert.equal(fs.existsSync(overrides.LOADER_SCRIPT_PATH), false);
    assert.deepEqual(fs.readFileSync(asarPath), pureAsarBuf);

    // Legacy V1 resources/app.asar.v2.34.0.orig WITHOUT .json migrates with ZERO writes inside vendor resources/
    const legacyOrigPath = path.join(resourcesDir, 'app.asar.v2.34.0.orig');
    fs.writeFileSync(legacyOrigPath, pureAsarBuf);
    const resourcesBefore = fs.readdirSync(resourcesDir).sort();
    const resInst = installAsarAddonHost(ctx.paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(resInst.status, 'INSTALLED');
    const resourcesAfter = fs.readdirSync(resourcesDir).sort();
    assert.deepEqual(resourcesAfter, resourcesBefore, 'must NOT write .orig.json into vendor resources/');
    assert.equal(fs.existsSync(`${legacyOrigPath}.json`), false);
    assert.equal(fs.existsSync(resInst.backupPath), true);
    assert.equal(fs.existsSync(`${resInst.backupPath}.json`), true);

    // Roll back so lifecycle.installHost can run full install + O-2b corrupt runtime re-stage
    fs.writeFileSync(asarPath, pureAsarBuf);
    fs.rmSync(overrides.BACKUPS_DIR, { recursive: true, force: true });
    fs.unlinkSync(legacyOrigPath);

    // O-2b: Pre-existing corrupt/empty runtime/<buildSha8>/ is detected and re-staged cleanly
    const realBuildInfo = readDistRuntimeBuildInfo();
    const corruptRuntimeDir = path.join(overrides.RUNTIME_DIR, realBuildInfo.buildSha8);
    fs.mkdirSync(corruptRuntimeDir, { recursive: true });
    fs.writeFileSync(path.join(corruptRuntimeDir, 'junk.txt'), 'broken', 'utf8');

    const lifecycle = createElectronHostLifecyclePort();
    const instOk = lifecycle.installHost(ctx);
    assert.equal(instOk.ok, true);
    assert.equal(fs.existsSync(path.join(corruptRuntimeDir, 'main', 'init-main.js')), true);
    assert.equal(fs.existsSync(path.join(corruptRuntimeDir, 'junk.txt')), false);

    // getHostStatus & diagnoseHost detect installed loader buildSha8 & missing loader/runtime
    assert.equal(lifecycle.getHostStatus(ctx).installedBuildSha8, realBuildInfo.buildSha8);
    assert.equal(lifecycle.diagnoseHost(ctx).healthy, true);

    // Deleting staged runtime breaks diagnoseHost health
    fs.unlinkSync(path.join(corruptRuntimeDir, 'main', 'init-main.js'));
    const diagBrokenRuntime = lifecycle.diagnoseHost(ctx);
    assert.equal(diagBrokenRuntime.stagedRuntimePresent, false);
    assert.equal(diagBrokenRuntime.healthy, false);

    // Restore staged runtime & test CLI --doctor trustPolicy checks
    fs.copyFileSync(
      path.join(realBuildInfo.distRuntimeDir, 'main', 'init-main.js'),
      path.join(corruptRuntimeDir, 'main', 'init-main.js')
    );
    const store = createElectronAddonStorePort();
    const trustPort = createElectronTrustPolicyPort();
    const cli = createCliApp({
      hostLifecycle: lifecycle,
      addonStore: store,
      trustPolicy: trustPort,
      defaultProfile: ANTIGRAVITY_HOST_PROFILE,
    });

    // Register active trusted plugin without approval -> doctor.healthy === false
    const trustedDir = path.join(pluginsRoot, 'trusted-unapproved');
    fs.mkdirSync(trustedDir, { recursive: true });
    fs.writeFileSync(path.join(trustedDir, 'hook.cjs'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'trusted-unapproved.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'trusted-unapproved',
        displayName: 'Trusted Unapproved',
        version: '2.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.cjs' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 10,
      }),
      'utf8'
    );
    const docUnapproved = cli.buildDoctorReport(overrides);
    assert.equal(docUnapproved.healthy, false);
    assert.deepEqual(docUnapproved.trustPolicy.unapprovedTrustedAddons, ['trusted-unapproved']);

    // Corrupt trust-policy.json -> listApproved preserves reason & doctor.healthy === false
    fs.writeFileSync(overrides.TRUST_POLICY_PATH, '{broken json', 'utf8');
    const listed = trustPort.listApproved(ctx);
    assert.equal(listed.ok, false);
    assert.equal(listed.reason, 'ERR_TRUST_POLICY_READ_FAILED');
    const docCorrupt = cli.buildDoctorReport(overrides);
    assert.equal(docCorrupt.healthy, false);
    assert.equal(docCorrupt.trustPolicy.ok, false);

    // Documentation reflects current architecture & security boundaries accurately without overstated sandbox wording
    const archDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ARCHITECTURE.md'), 'utf8');
    const archDocKo = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ARCHITECTURE.ko.md'), 'utf8');
    const tcDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'TEST_CASES.md'), 'utf8');
    const readmeEn = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
    const readmeKo = fs.readFileSync(path.join(REPO_ROOT, 'README.ko.md'), 'utf8');
    const secEn = fs.readFileSync(path.join(REPO_ROOT, 'SECURITY.md'), 'utf8');
    const secKo = fs.readFileSync(path.join(REPO_ROOT, 'SECURITY.ko.md'), 'utf8');
    assert.equal(archDoc.includes('main-world fallback'), false);
    assert.match(archDoc, /blocking `require\(\)` of/);
    assert.match(archDocKo, /`require\(\)` 호출을 차단/);
    assert.match(tcDoc, /v5\.0\.0/);
    assert.match(tcDoc, /TC-V2-008/);
    assert.match(readmeEn, /SECURITY\.md/);
    assert.match(readmeKo, /SECURITY\.ko\.md/);
    assert.match(secEn, /security\/advisories\/new/);
    assert.match(secKo, /security\/advisories\/new/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
