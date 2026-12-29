'use strict';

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

module.exports = {
  assert,
  fs,
  os,
  path,
  EventEmitter,
  spawn,
  acorn,
  ANTIGRAVITY_HOST_PROFILE,
  createRendererKernel,
  createRendererInjector,
  createHostOriginResolver,
  createPortalArbiter,
  createPreloadRegistrar,
  validateSafeCssText,
  scopeCssToOwner,
  createStyleManager,
  createSlotManager,
  isElementInsideIgnored,
  snapshotPluginBundleInMemory,
  loadVerifiedMainHookModule,
  readVerifiedRendererBundle,
  createElectronHostLifecyclePort,
  resolveElectronPaths,
  readDistRuntimeBuildInfo,
  createElectronAddonStorePort,
  createElectronTrustPolicyPort,
  installAsarAddonHost,
  createCliApp,
  REPO_ROOT,
  KERNEL_BUNDLE_SRC,
  createIsolatedWorldProcess,
  createMockElement,
  createMockDocAndWin,
  buildMinimalSyntheticAsar,
};
