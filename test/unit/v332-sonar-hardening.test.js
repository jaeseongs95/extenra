'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { validateSafeCssText } = require('../../src/runtime/renderer/style-manager');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { normalizePublicUrl, encodePairingCode } = require('../../src/runtime/main/remote-bridge-server');
const { normalizeBridgeBaseUrl } = require('../../src/adapters/remote-web/remote-host-transport');
const { createManifestValidator, resolveConfinedScriptPath } = require('../../src/core/manifest-validator');
const { snapshotPluginBundleInMemory, executeInMemoryMainHookBundle } = require('../../src/runtime/main/trust-verifier');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { transformExactSize } = require('../../src/adapters/electron/asar-patcher');
const { normalizeUpdateBaseUrl, normalizeHostLibUrl } = require('../../scripts/build-remote');
const { createTestHost } = require('../../packages/sdk/src/index');

const KERNEL_BUNDLE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
const PRELOAD_BRIDGE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'preload', 'preload-bridge.cjs');

test('TC-V332-SONAR-01: style-manager linear regexes, NUL replacement, hex parseInt, and unquoted url() lexer branches', () => {
  // NUL char preprocessing + valid owner CSS
  assert.equal(validateSafeCssText('.ok { content: "a\0b"; }', { scope: 'owner' }).ok, true);

  // Unquoted url(...) lexer branches: comment, quoted string with escape, outside backslash, quoted url, valid/invalid unquoted url
  assert.equal(
    validateSafeCssText(
      '/* block comment */ .a\\-b { content: "hi \\"quote\\""; background: url("#local-grad"); }',
      { scope: 'owner' }
    ).ok,
    true
  );
  const quotedExtUrl = validateSafeCssText('.a { background: url("https://example.com/a.png"); }', { scope: 'owner' });
  assert.equal(quotedExtUrl.ok, false);
  assert.equal(quotedExtUrl.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');
  const unquotedExtUrl = validateSafeCssText('.a { background: url(https://example.com/a.png   ); }', { scope: 'owner' });
  assert.equal(unquotedExtUrl.ok, false);
  assert.equal(unquotedExtUrl.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');
  assert.equal(
    validateSafeCssText('.a { background: url(#local-clip   ); }', { scope: 'owner' }).ok,
    true
  );
  assert.equal(
    validateSafeCssText('.a { background: url(foo bar); }', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a { background: url(unclosed', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a { background: url(foo/*bar*/); }', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a { background: url(   ', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a { content: "\\61\\62"; }', { scope: 'owner' }).ok,
    true
  );

  // Backtracking-free @-escape and & sibling checks
  assert.equal(
    validateSafeCssText(`${'@'.repeat(500)}x { color: red; }`, { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('@\\media screen { .x { color: red; } }', { scope: 'owner' }).reason,
    'ERR_FORBIDDEN_CSS_AT_RULE'
  );
  assert.equal(
    validateSafeCssText('.x { & + .y { color: red; } }', { scope: 'owner' }).reason,
    'ERR_FORBIDDEN_CSS_NESTING'
  );
  assert.equal(
    validateSafeCssText(`.x { ${'&'.repeat(300)} .y { color: red; } }`, { scope: 'owner' }).reason,
    'ERR_FORBIDDEN_CSS_NESTING'
  );
});

test('TC-V332-SONAR-02: section-action-registry linear stripCountSuffix covers all branches without backtracking', () => {
  function makeMockNode(tag, text = '') {
    const attrs = Object.create(null);
    const node = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      textContent: text,
      children: [],
      childNodes: [],
      parentElement: null,
      parentNode: null,
      style: {},
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      appendChild(ch) {
        ch.parentElement = this;
        ch.parentNode = this;
        this.children.push(ch);
        this.childNodes.push(ch);
        return ch;
      },
      insertBefore(ch, ref) {
        ch.parentElement = this;
        ch.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx === -1) {
          this.children.push(ch);
          this.childNodes.push(ch);
        } else {
          this.children.splice(idx, 0, ch);
          this.childNodes.splice(idx, 0, ch);
        }
        return ch;
      },
      removeChild(ch) {
        this.children = this.children.filter((c) => c !== ch);
        this.childNodes = this.childNodes.filter((c) => c !== ch);
        ch.parentElement = null;
        ch.parentNode = null;
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector(sel) {
        if (sel === 'button, a, [role="button"]') {
          return this.children.find((c) => c.tagName === 'BUTTON') || null;
        }
        return null;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (n) => {
          for (const ch of n.children) {
            if (sel.includes('h2') && ch.tagName === 'H2') res.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return res;
      },
    };
    return node;
  }

  for (const labelText of ['MCP Servers (12)', 'MCP Servers ( 3 )', 'MCP Servers 42', 'MCP Servers']) {
    const body = makeMockNode('body');
    const row = makeMockNode('div');
    const heading = makeMockNode('h2', labelText);
    const actionsBox = makeMockNode('div');
    actionsBox.appendChild(makeMockNode('button', 'Refresh'));
    row.appendChild(heading);
    row.appendChild(actionsBox);
    body.appendChild(row);

    const doc = {
      body,
      head: makeMockNode('head'),
      documentElement: body,
      createElement: (tag) => makeMockNode(tag),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
    };
    const reg = createSectionActionRegistry(doc, {}, {
      uiSectionTargets: {
        'mcp-servers': {
          headingTexts: ['MCP Servers'],
          labelSelectors: ['h2'],
          allowCountSuffix: true,
        },
      },
    });
    const h = reg.registerSectionAction('p1', { target: 'mcp-servers', id: 'btn', label: 'Manage', onClick() {} });
    reg.syncDomNow();
    assert.equal(actionsBox.children.length, 2, `Should mount on heading "${labelText}"`);
    h.dispose();
    reg.dispose();
  }

  // Non-numeric / mismatched parenthetical / plain unrelated heading must NOT match
  for (const nonMatching of ['MCP Servers (beta)', 'MCP Servers 12)', 'Other Section', '   ']) {
    const body2 = makeMockNode('body');
    const row2 = makeMockNode('div');
    row2.appendChild(makeMockNode('h2', nonMatching));
    const actions2 = makeMockNode('div');
    actions2.appendChild(makeMockNode('button', 'Refresh'));
    row2.appendChild(actions2);
    body2.appendChild(row2);
    const doc2 = {
      body: body2,
      head: makeMockNode('head'),
      documentElement: body2,
      createElement: (tag) => makeMockNode(tag),
      querySelectorAll: (sel) => body2.querySelectorAll(sel),
    };
    const reg2 = createSectionActionRegistry(doc2, {}, {
      uiSectionTargets: {
        'mcp-servers': { headingTexts: ['MCP Servers'], labelSelectors: ['h2'], allowCountSuffix: true },
      },
    });
    reg2.registerSectionAction('p1', { target: 'mcp-servers', id: 'btn', label: 'Manage', onClick() {} });
    reg2.syncDomNow();
    assert.equal(actions2.children.length, 1, `Should not match "${nonMatching}"`);
    reg2.dispose();
  }
});

test('TC-V332-SONAR-03: linear trailing-slash/separator strippers, RGB regex, comment stripper, and temp-dir CJS execution', () => {
  // Trailing slashes (no backtracking) across remote-bridge-server, remote-host-transport, build-remote
  const pub = normalizePublicUrl('https://bridge.example.com///');
  assert.equal(pub.ok, true);
  assert.equal(pub.value, 'https://bridge.example.com');
  const pubClean = normalizePublicUrl('https://bridge.example.com/api');
  assert.equal(pubClean.ok, true);
  assert.equal(pubClean.value, 'https://bridge.example.com/api');

  const tr = normalizeBridgeBaseUrl('http://127.0.0.1:19384///');
  assert.equal(tr.ok, true);
  assert.equal(tr.baseUrl, 'http://127.0.0.1:19384');

  const pair = encodePairingCode({ url: 'https://bridge.example.com///', token: 'a'.repeat(40) });
  assert.ok(pair && pair.startsWith('ag-bridge-v1:'));

  assert.equal(normalizeUpdateBaseUrl('https://cdn.example.com/extenra///'), 'https://cdn.example.com/extenra');
  assert.equal(normalizeUpdateBaseUrl('https://cdn.example.com/extenra/path'), 'https://cdn.example.com/extenra/path');
  const sha = 'a'.repeat(64);
  assert.equal(
    normalizeHostLibUrl(`https://cdn.example.com/lib.js#sha256=${sha}`),
    `https://cdn.example.com/lib.js#sha256=${sha}`
  );
  assert.equal(normalizeHostLibUrl('https://cdn.example.com/lib.js'), 'https://cdn.example.com/lib.js');

  // Trailing path separators in manifest-validator without fsPort
  const conf = resolveConfinedScriptPath('dist/renderer.js', '/opt/plugins/demo///\\\\', { checkExists: false });
  assert.equal(conf.ok, true);
  assert.equal(conf.resolvedPath, '/opt/plugins/demo/dist/renderer.js');

  const validator = createManifestValidator();
  const vRes = validator.validate(
    {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId: 'demo-plugin',
      displayName: 'Demo',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    },
    { pluginsRootDir: '/opt/plugins///\\\\', checkFilesExist: false }
  );
  assert.equal(vRes.ok, true);
  assert.equal(vRes.resolvedEntries.rendererBundleRoot, '/opt/plugins/demo-plugin/dist');
  assert.equal(vRes.resolvedEntries.rendererBundleEntry, '/opt/plugins/demo-plugin/dist/renderer.js');

  // asar-patcher linear isSafeStandaloneAsciiComment (strips safe ASCII comment, preserves non-ASCII)
  const origJs = [
    '\t//   Safe ASCII comment with enough padding bytes for replacement',
    '// 한글 주석 보존',
    'const x = 1;',
    '',
  ].join('\n');
  const patchedBuf = transformExactSize(Buffer.from(origJs, 'utf8'), 'const x = 1;', 'const x = 1234567890;', 'MARKER');
  assert.equal(patchedBuf.length, Buffer.byteLength(origJs, 'utf8'));
  assert.ok(patchedBuf.toString('utf8').includes('const x = 1234567890;'));
  assert.ok(patchedBuf.toString('utf8').includes('한글 주석 보존'));

  // Theme RGB color parsing (comma and space syntax)
  for (const [bg, expectedMode] of [
    ['rgb(245, 245, 250)', 'light'],
    ['rgb(245 245 250 / 0.9)', 'light'],
    ['rgba(18, 20, 24, 1)', 'dark'],
  ]) {
    const doc = {
      documentElement: { lang: 'ko', getAttribute: () => null },
      body: {},
    };
    const win = {
      getComputedStyle: () => ({ backgroundColor: bg }),
    };
    const ti = createThemeAndI18n(doc, win);
    assert.equal(ti.getSnapshot().mode, expectedMode, `Expected ${expectedMode} for ${bg}`);
    ti.dispose();
  }

  // Temp-dir CJS execution in trust-verifier (real Node process inside verified private extenra-mh-* directory)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-sonar-mh-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'hook.js'),
      'module.exports = { hasProcess: typeof process !== "undefined", file: __filename, dir: __dirname };\n',
      'utf8'
    );
    const snap = snapshotPluginBundleInMemory(dir);
    const mod = executeInMemoryMainHookBundle(snap, 'hook.js');
    assert.equal(mod.hasProcess, true);
    assert.ok(mod.file.endsWith('hook.js'));
    assert.ok(path.basename(mod.dir).startsWith('extenra-mh-'));
    assert.equal(path.dirname(mod.dir), fs.realpathSync(os.tmpdir()));
    assert.equal(path.dirname(mod.file), mod.dir);
    assert.notEqual(mod.dir, snap.realRoot);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-V332-SONAR-04: failure-path WebCrypto fail-closed, SDK sorted secretsList, and init-main async disposal safety', async () => {
  // 1. kernel.js must fail closed with ERR_WEBCRYPTO_UNAVAILABLE instead of falling back to Math.random()
  const { spawnSync } = require('node:child_process');
  const childDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-child-'));
  const childFile = path.join(childDir, 'no-crypto.cjs');
  let childOut;
  try {
    fs.writeFileSync(
      childFile,
      [
        "'use strict';",
        'const bareWin = {',
        '  document: { body: {}, head: {}, documentElement: {}, createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }) },',
        "  location: { protocol: 'http:', host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' },",
        '  addEventListener() {},',
        '  removeEventListener() {},',
        '};',
        'bareWin.window = bareWin;',
        "Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: bareWin });",
        "Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: bareWin.document });",
        "Object.defineProperty(globalThis, 'crypto', { configurable: true, writable: true, value: undefined });",
        `require(${JSON.stringify(KERNEL_BUNDLE_PATH)});`,
        "const bootRes = globalThis.__addonHostKernel.boot({ hostToken: 'tok-test-unit-0123456789abcdef', docGenId: 1 });",
        'let stageErr = "";',
        'try {',
        "  globalThis.__addonHostKernel.stagePluginHandle({ pluginId: 'demo', trustLevel: 'restricted', capabilities: ['renderer'] }, 'tok-test-unit-0123456789abcdef');",
        '} catch (e) { stageErr = String(e && e.message || e); }',
        'process.stdout.write(JSON.stringify({ bootOk: bootRes.ok, stageErr }));',
      ].join('\n'),
      'utf8'
    );
    const res = spawnSync(process.execPath, [childFile], { encoding: 'utf8', timeout: 5000 });
    assert.equal(res.status, 0, `no-crypto child exited ${res.status}: ${res.stderr}`);
    childOut = JSON.parse(res.stdout);
  } finally {
    fs.rmSync(childDir, { recursive: true, force: true });
  }
  assert.equal(childOut.bootOk, true);
  assert.match(childOut.stageErr, /ERR_WEBCRYPTO_UNAVAILABLE/);

  // 2. SDK test-host secretsList uses deterministic comparator
  const host = createTestHost({ surface: 'desktop' });
  const sdkCtx = await host.mountPlugin({
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'demo-sdk',
    displayName: 'Demo SDK',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    permissions: { secrets: { maxKeys: 4, maxBytes: 1024, allowRead: true } },
  });
  await sdkCtx.secrets.set('z_key', '1');
  await sdkCtx.secrets.set('a_key', '2');
  await sdkCtx.secrets.set('m_key', '3');
  const listRes = await sdkCtx.secrets.keys();
  assert.deepEqual(listRes, ['a_key', 'm_key', 'z_key']);

  // 3. init-main will-quit & dispose handle async rejecting mainHook disposal cleanly without unhandled rejections
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-sonar-init-'));
  const unhandledRejections = [];
  const onUnhandledRejection = (reason) => {
    unhandledRejections.push(reason);
  };
  process.on('unhandledRejection', onUnhandledRejection);
  try {
    const addonsDir = path.join(dir, 'addons');
    const pluginsRoot = path.join(dir, 'plugins');
    const hookPluginDir = path.join(pluginsRoot, 'sonar-reject-hook');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(hookPluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(hookPluginDir, 'hook.cjs'),
      [
        "'use strict';",
        'module.exports = {',
        '  onMainReady(broker) {',
        '    broker.onDispose(() => Promise.reject(new Error("ASYNC_HOOK_DISPOSE_BOOM")));',
        '  },',
        '  dispose() {',
        '    return Promise.reject(new Error("EXPORTED_DISPOSE_BOOM"));',
        '  },',
        '};',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'sonar-reject-hook.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'sonar-reject-hook',
        displayName: 'Sonar Reject Hook',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.cjs' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
      }),
      'utf8'
    );
    const snap = snapshotPluginBundleInMemory(hookPluginDir);
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');
    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'sonar-reject-hook': {
            pluginId: 'sonar-reject-hook',
            version: '1.0.0',
            mainHookBundleSha256: snap.bundleSha256,
            approvedAt: new Date().toISOString(),
          },
        },
      }),
      'utf8'
    );

    const listeners = new Map();
    const unregisteredPreloads = [];
    const ipcOnHandlers = new Map();
    const ipcHandleHandlers = new Map();
    const app = {
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev).add(fn);
      },
      removeListener(ev, fn) {
        if (listeners.has(ev)) listeners.get(ev).delete(fn);
      },
    };
    const defaultSession = {
      getPreloadScripts: () => [],
      registerPreloadScript: () => 'p1',
      unregisterPreloadScript(id) {
        unregisteredPreloads.push(id);
      },
    };
    const ipcMain = {
      on(ch, fn) {
        ipcOnHandlers.set(ch, fn);
      },
      handle(ch, fn) {
        ipcHandleHandlers.set(ch, fn);
      },
      removeListener(ch, fn) {
        if (ipcOnHandlers.get(ch) === fn) ipcOnHandlers.delete(ch);
      },
      removeHandler(ch) {
        ipcHandleHandlers.delete(ch);
      },
    };

    const controller = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsRoot,
        configJsonPath: configPath,
        trustPolicyPath: trustPath,
        profile: ANTIGRAVITY_HOST_PROFILE,
        preloadBridgePath: PRELOAD_BRIDGE_PATH,
        kernelBundlePath: KERNEL_BUNDLE_PATH,
      },
      { app, session: { defaultSession }, ipcMain }
    );
    controller.start();
    assert.ok(ipcHandleHandlers.size > 0 && ipcOnHandlers.size > 0, 'start() must register IPC handlers before dispose()');
    await controller.reconcileMainHooks();
    assert.equal(
      controller.getAddonLifecycleStates()['sonar-reject-hook'],
      'ACTIVE',
      'Trusted mainHook must activate before will-quit'
    );

    const willQuitListeners = Array.from(listeners.get('will-quit') || []);
    assert.equal(willQuitListeners.length > 0, true, 'start() must register will-quit listener');
    for (const fn of willQuitListeners) {
      fn();
    }
    await new Promise((r) => setTimeout(r, 80));
    await controller.dispose();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(unhandledRejections.length, 0, 'Async rejecting mainHook disposal must produce zero unhandled rejections');
    assert.equal(controller.getAddonLifecycleStates()['sonar-reject-hook'], 'DISPOSED');
    const diags = controller.getDiagnostics();
    assert.ok(
      diags.filter((d) => d.code === 'MAIN_HOOK_DISPOSE_ERR' && d.detail.includes('ERR_MAIN_HOOK_DISPOSE_FAILED')).length >= 2,
      'Broker onDispose and exported dispose() async rejections must be caught and recorded with closed diagnostic codes'
    );
    assert.equal(
      diags.some((d) => d.detail.includes('ASYNC_HOOK_DISPOSE_BOOM') || d.detail.includes('EXPORTED_DISPOSE_BOOM')),
      false,
      'Raw exception messages must not leak into diagnostics'
    );
    assert.equal(ipcHandleHandlers.size, 0, 'dispose() must remove registered ipcMain.handle listeners');
    assert.equal(ipcOnHandlers.size, 0, 'dispose() must remove registered ipcMain.on listeners');
  } finally {
    process.removeListener('unhandledRejection', onUnhandledRejection);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
