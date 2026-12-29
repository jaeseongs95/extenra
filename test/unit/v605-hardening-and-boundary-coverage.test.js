'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

// Track B: SDK / Core / Build scripts
const agAddon = require('../../packages/sdk/bin/ag-addon');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const {
  transpileSingleEsmModule,
  transpileEsmTreeToCjsDir,
} = require('../../packages/sdk/src/esm-cjs-transpiler');
const acorn = require('../../packages/sdk/dist/acorn.cjs');
const { validateAddonManifest } = require('../../src/core/manifest-validator');
const { normalizeManifest } = require('../../src/core/manifest-normalizer');
const { compileSchemaValidator } = require('../../src/core/json-schema-validator');
const { validateUiCondition } = require('../../src/core/ui-schema-validator');
const { sanitizeNetHeaders, evaluateNetRequest } = require('../../src/core/net-policy');
const packRuntimeRelease = require('../../scripts/pack-runtime-release');
const buildHub = require('../../scripts/build-hub');
const buildRuntime = require('../../scripts/build-runtime');
const buildRemote = require('../../scripts/build-remote');

// Track C: Main runtime
const trustVerifier = require('../../src/runtime/main/trust-verifier');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const {
  createConfigBridge,
  writeFileScopeSnapshot,
} = require('../../src/runtime/main/config-bridge');
const {
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  invokePostWriteRpc,
} = require('../../src/runtime/main/config-post-write-rpc');
const {
  normalizeScopeActionSpec,
  executeScopeAction,
} = require('../../src/runtime/main/config-scope-actions');
const { patchLoaderShimVersionAndRuntime } = require('../../src/runtime/main/host-self-updater');
const {
  isCommandOnPath,
  resolveBuildRemoteCommand,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
const {
  parseSha256SumsText,
  verifyEd25519Signature,
  checkGitHubAssetDigest,
} = require('../../src/runtime/main/trusted-asset-verifier');
const { createUpdateSurvivalHook } = require('../../src/runtime/main/update-survival-hook');
const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');

// Track D: Adapters & Profiles
const {
  sanitizeChildSpawnEnv,
  renameWithTransientRetrySync,
} = require('../../src/adapters/fs-safety');
const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  enqueueLockPathOp,
  getLockDiagnostics,
} = require('../../src/adapters/fs-lock-atomic');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');
const {
  readBackupIndex,
  pruneBackups,
  verifyAllAsarIntegrity,
} = require('../../src/adapters/electron/asar-patcher');
const {
  resolveExternalNodeExecutable,
  reconcileElectronHost,
} = require('../../src/adapters/electron/update-reconciler');
const { createEnvLauncherTransport } = require('../../src/adapters/electron/env-launcher-transport');
const antigravityProfile = require('../../src/profiles/antigravity');

// Track E: Renderer
const {
  shadowThenableDeep,
  shadowThenableOnResolvedValue,
} = require('../../src/runtime/renderer/promise-safe');
const {
  validateSafeCssText,
  scopeCssToOwner,
} = require('../../src/runtime/renderer/style-manager');
const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { createEventBus } = require('../../src/runtime/renderer/event-bus');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createBrowserIo } = require('../../src/runtime/renderer/browser-io');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

// Track F: Remote Web
const { collectRemoteWebAddons } = require('../../src/adapters/remote-web/addon-collector');
const {
  createElementSafe,
  clearChildrenSafe,
} = require('../../src/adapters/remote-web/dom-guard');
const { startRemoteLanServer } = require('../../src/adapters/remote-web/remote-lan-server');
const {
  parsePairingCode,
  createRemoteHostTransport,
} = require('../../src/adapters/remote-web/remote-host-transport');
const { createScopedTrustedTypesGuard } = require('../../src/adapters/remote-web/trusted-types-guard');
const { encodeQrMatrix, renderQrAscii } = require('../../src/adapters/remote-web/qr-ascii');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function writeFiles(rootDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(rootDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

function baseManifest(overrides = {}) {
  return {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'com.example.boundary',
    displayName: 'Boundary Addon',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
    },
    isolation: {
      noTranslate: true,
      i18nSelfManaged: false,
    },
    ...overrides,
  };
}

function withPatchedObjectProto(key, descriptor, fn) {
  const hadOwn = Object.prototype.hasOwnProperty.call(Object.prototype, key);
  const prevDesc = hadOwn ? Object.getOwnPropertyDescriptor(Object.prototype, key) : null;
  Object.defineProperty(Object.prototype, key, {
    configurable: true,
    enumerable: true,
    ...descriptor,
  });
  const restore = () => {
    if (hadOwn && prevDesc) Object.defineProperty(Object.prototype, key, prevDesc);
    else delete Object.prototype[key];
  };
  let result;
  try {
    result = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(restore);
  }
  restore();
  return result;
}

function httpRequestRaw({ host = '127.0.0.1', port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path: reqPath, headers, setHost: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

function createFakeDomDocument() {
  class FakeNode {
    constructor(nodeType, nodeName) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.attributes = new Map();
      this._text = '';
      this.className = '';
      this.style = {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      };
      this.dataset = {};
      this.disabled = false;
      this.value = '';
      this.checked = false;
      this.open = false;
      this.isConnected = false;
      Object.defineProperties(this, {
        childNodes: { value: [], writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        listeners: { value: new Map(), writable: true, configurable: true, enumerable: false },
        shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
        host: { value: null, writable: true, configurable: true, enumerable: false },
        _closedRoot: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }
    get firstChild() { return this.childNodes[0] || null; }
    get parentElement() { return this.parentNode; }
    get children() { return this.childNodes.filter((c) => c && c.nodeType === 1); }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v ?? ''); this.childNodes = []; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 32, right: 100, bottom: 32 }; }
    appendChild(child) {
      if (child && child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      if (child) {
        child.parentNode = this;
        const setConnected = (node, val) => {
          node.isConnected = val;
          for (const ch of node.childNodes || []) setConnected(ch, val);
        };
        setConnected(child, this.isConnected);
        this.childNodes.push(child);
      }
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        child.isConnected = false;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    setAttribute(name, val) { this.attributes.set(name, String(val)); }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    removeAttribute(name) { this.attributes.delete(name); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(evt) {
      const list = (this.listeners.get(evt.type) || []).slice();
      for (const fn of list) fn(evt);
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
    }
    querySelectorAll(selector) {
      const out = [];
      const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?]$/.exec(selector);
      const walk = (node) => {
        for (const ch of node.childNodes || []) {
          if (attrMatch && ch.attributes) {
            const val = ch.getAttribute(attrMatch[1]);
            if (val !== null && (attrMatch[2] === undefined || val === attrMatch[2])) out.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    attachShadow() {
      const sr = new FakeNode(11, '#document-fragment');
      sr.host = this;
      return sr;
    }
    focus() {}
    close() { this.open = false; }
    showModal() { this.open = true; }
    showPopover() { this.open = true; }
    hidePopover() { this.open = false; }
  }
  const doc = new FakeNode(9, '#document');
  doc.isConnected = true;
  doc.body = new FakeNode(1, 'BODY');
  doc.body.isConnected = true;
  doc.head = new FakeNode(1, 'HEAD');
  doc.head.isConnected = true;
  doc.documentElement = new FakeNode(1, 'HTML');
  doc.documentElement.isConnected = true;
  doc.createElement = (tag) => new FakeNode(1, String(tag).toUpperCase());
  doc.createTextNode = (txt) => {
    const n = new FakeNode(3, '#text');
    n._text = String(txt ?? '');
    return n;
  };
  doc.appendChild(doc.documentElement);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

// ============================================================================
// Track B: SDK / Core / Build Scripts
// ============================================================================

test('ag-addon enforces 512 KiB manifest bound, splits read vs JSON errors, rejects unsafe segment chars, fails closed on throwing validator, and stages single-read output', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0550', (t) => {
  const dir = makeTempDir(t, 'extenra-ag-bound-');

  // 512 KiB + 1 manifest rejection
  const bigManifestPath = path.join(dir, 'big.json');
  fs.writeFileSync(bigManifestPath, '{' + ' '.repeat(agAddon.MAX_MANIFEST_JSON_BYTES) + '}');
  assert.throws(
    () => agAddon.readContainedManifestJson(bigManifestPath, 'big.json'),
    (err) => err && err.code === agAddon.SDK_CLI_ERROR.INVALID_MANIFEST_PATH && err.message.includes('manifest-too-large')
  );

  // ERR_MANIFEST_READ_FAILED vs ERR_MANIFEST_INVALID_JSON
  const missingPath = path.join(dir, 'does-not-exist.json');
  assert.throws(
    () => agAddon.readContainedManifestJson(missingPath, 'does-not-exist.json'),
    (err) => err && err.code === 'ERR_MANIFEST_READ_FAILED'
  );
  const corruptPath = path.join(dir, 'corrupt.json');
  fs.writeFileSync(corruptPath, '{ bad json');
  assert.throws(
    () => agAddon.readContainedManifestJson(corruptPath, 'corrupt.json'),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID_JSON'
  );

  // Trailing space, control char, and non-NFC segment rejection
  assert.equal(agAddon.resolveContainedRelativePath(dir, 'src/trailing ', { mustExist: false }).ok, false);
  assert.equal(agAddon.resolveContainedRelativePath(dir, 'src/bad\u0007.js', { mustExist: false }).ok, false);
  const nfdSeg = 'cafe\u0301.js';
  assert.notEqual(nfdSeg, nfdSeg.normalize('NFC'));
  assert.equal(agAddon.resolveContainedRelativePath(dir, `src/${nfdSeg}`, { mustExist: false }).ok, false);

  // Throwing workspace validator fails closed with ERR_SDK_MANIFEST_VALIDATOR_UNAVAILABLE
  const projectDir = makeTempDir(t, 'extenra-ag-proj-');
  const throwingValidator = path.join(dir, 'throwing-validator.js');
  fs.writeFileSync(throwingValidator, "'use strict'; throw new Error('boom-validator');\n");
  writeFiles(projectDir, {
    'addon-manifest.v4.json': JSON.stringify(baseManifest({ pluginId: 'com.example.valfail' }), null, 2),
    'src/index.js': "'use strict'; module.exports = function setup() {};\n",
  });
  const checkRes = agAddon.cmdCheck(projectDir, { validatorCandidates: [throwingValidator] });
  assert.equal(checkRes.ok, false);
  assert.equal(checkRes.reason, 'ERR_SDK_MANIFEST_VALIDATOR_UNAVAILABLE');
  assert.equal(checkRes.errors.some((e) => e.includes('boom-validator')), true);

  // cmdBuildOrPack single-read stage integrity (writes matching SHA256SUMS.txt & manifest integrity)
  const buildDir = makeTempDir(t, 'extenra-ag-stage-');
  const hookBody = "'use strict'; module.exports = function register() { return { dispose() {} }; };\n";
  const manifest = baseManifest({
    pluginId: 'com.example.singleread',
    trustLevel: 'trusted',
    capabilities: ['renderer', 'mainHook'],
    entry: {
      rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
      mainHookScript: 'main/hook.js',
    },
  });
  writeFiles(buildDir, {
    'addon-manifest.v4.json': JSON.stringify(manifest, null, 2),
    'src/index.js': "'use strict'; module.exports = function setup(ctx) { void ctx; };\n",
    'main/hook.js': hookBody,
  });
  const buildRes = agAddon.cmdBuildOrPack(buildDir, 'build');
  assert.equal(buildRes.ok, true, JSON.stringify(buildRes.errors));
  const stagedManifest = JSON.parse(fs.readFileSync(path.join(buildRes.distDir, 'addon-manifest.v4.json'), 'utf8'));
  const stagedHook = fs.readFileSync(path.join(buildRes.distDir, 'main', 'hook.js'));
  const actualHookSha = crypto.hash('sha256', stagedHook, 'hex');
  assert.equal(buildRes.mainHookBundleSha256, actualHookSha);
  assert.equal(stagedManifest.integrity.mainHookBundleSha256, actualHookSha);
  const sumsText = fs.readFileSync(path.join(buildRes.distDir, 'SHA256SUMS.txt'), 'utf8');
  assert.equal(sumsText.includes(`${actualHookSha}  main/hook.js`), true);
}));

test('test-host generates 20 unique backup names/hashes, avoids ghost actions leak, and rejects undeclared scopes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0551', async () => {
  const manifest = baseManifest({
    pluginId: 'com.example.testhost',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    configBridge: {
      scopes: [{ scopeId: 'antigravity:scope.rw', access: 'rw' }],
    },
  });
  const host = createTestHost({
    configScopes: {
      'antigravity:scope.rw': { data: { n: 0 } },
    },
  });
  const ctx = await host.mountPlugin(manifest, () => {});
  assert.ok(ctx && ctx.configBridge);

  // No ghost s.actions leak when actions are omitted
  const scopesList = Array.isArray(ctx.configBridge.scopes) ? ctx.configBridge.scopes : [];
  assert.equal(Object.hasOwn(scopesList[0] || {}, 'actions'), false);

  const hashes = new Set();
  const backupNames = new Set();
  let lastSha = null;
  for (let i = 1; i <= 20; i += 1) {
    const wr = await ctx.configBridge.write(
      'antigravity:scope.rw',
      JSON.stringify({ n: i }),
      lastSha ? { expectedSha256: lastSha } : {}
    );
    assert.equal(wr.ok, true, JSON.stringify(wr));
    assert.ok(wr.currentSha256);
    assert.ok(wr.backupFileName);
    hashes.add(wr.currentSha256);
    backupNames.add(wr.backupFileName);
    lastSha = wr.currentSha256;
  }
  assert.equal(hashes.size, 20);
  assert.equal(backupNames.size, 20);

  // Undeclared scope rejected across read / listBackups / refresh / invokeAction
  for (const call of [
    () => ctx.configBridge.read('antigravity:scope.missing'),
    () => ctx.configBridge.listBackups('antigravity:scope.missing'),
    () => ctx.configBridge.refresh('antigravity:scope.missing'),
    () => ctx.configBridge.invokeAction('antigravity:scope.missing', 'refresh'),
  ]) {
    await assert.rejects(async () => call(), /ERR_CONFIG_SCOPE_NOT_DECLARED/);
  }
}));

test('esm-cjs-transpiler preserves ASI after import hoisting, emits strict directive, and enforces 512 KiB file cap', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0552', (t) => {
  const inputFiles = new Map([
    ['index.mjs', 'import { a } from "./dep.mjs";\nconst x = 1\nexport { x }\n(a)\n'],
    ['dep.mjs', 'export const a = 42;\n'],
  ]);
  const res = transpileSingleEsmModule(inputFiles.get('index.mjs'), 'index.mjs', inputFiles, acorn);
  assert.equal(res.cjsSource.startsWith("'use strict';"), true);
  assert.equal(/const x = 1;\s*\(\s*a\s*\)/.test(res.cjsSource), true, res.cjsSource);
  assert.doesNotThrow(() => acorn.parse(res.cjsSource, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true }));

  const dir = makeTempDir(t, 'extenra-esm-cap-');
  const esmDir = path.join(dir, 'esm');
  fs.mkdirSync(esmDir, { recursive: true });
  fs.writeFileSync(path.join(esmDir, 'index.mjs'), 'export const big = "' + 'x'.repeat(512 * 1024) + '";\n');
  const outDir = path.join(dir, 'cjs-out');
  assert.throws(
    () => transpileEsmTreeToCjsDir(esmDir, outDir, acorn),
    (err) => err && /file-too-large/.test(err.message)
  );
}));

test('manifest validator and normalizer allow ..foo.js while rejecting traversal and conflicting dual configBridge declarations', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0553', () => {
  const validDotDotPrefix = baseManifest({
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: '..foo.js',
        format: 'cjs',
      },
    },
  });
  assert.equal(validateAddonManifest(validDotDotPrefix, { checkFilesExist: false }).ok, true);

  for (const badEntry of ['../foo.js', '..']) {
    const bad = baseManifest({
      entry: {
        rendererBundle: {
          rootDir: 'src',
          entryFile: badEntry,
          format: 'cjs',
        },
      },
    });
    assert.equal(validateAddonManifest(bad, { checkFilesExist: false }).ok, false, `expected ${badEntry} rejected`);
  }

  const conflictingDual = baseManifest({
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    configBridge: {
      scopes: [{ scopeId: 'antigravity:scope.a', access: 'ro' }],
    },
    permissions: {
      configBridge: {
        scopes: [{ scopeId: 'antigravity:scope.b', access: 'rw' }],
      },
    },
  });
  const valRes = validateAddonManifest(conflictingDual, { checkFilesExist: false });
  assert.equal(valRes.ok, false);
  assert.equal(valRes.errors.some((e) => /Conflicting configBridge/.test(e)), true);
  assert.throws(() => normalizeManifest(conflictingDual));
}));

test('json-schema-validator checks items before uniqueItems and bounds cyclic/DAG uniqueItems comparisons', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0554', () => {
  const schema = {
    type: 'array',
    items: { type: 'string' },
    uniqueItems: true,
  };
  const validate = compileSchemaValidator(schema);
  assert.equal(validate([123, 123]), false);
  assert.ok(validate.errors && validate.errors.length >= 2);
  assert.equal(validate.errors[0].keyword, 'type');
  assert.equal(validate.errors.some((e) => e.keyword === 'uniqueItems'), true);

  const dagSchema = { type: 'array', uniqueItems: true };
  const validateDag = compileSchemaValidator(dagSchema);
  const wideItems = [];
  for (let i = 0; i < 100; i += 1) {
    const obj = {};
    for (let k = 0; k < 120; k += 1) {
      obj[`k${k}`] = { v: i * 1000 + k };
    }
    wideItems.push(obj);
  }
  assert.equal(validateDag(wideItems), false);
  assert.equal(validateDag.errors[0].keyword, 'uniqueItems');
  assert.match(validateDag.errors[0].message, /complex/i);

  const cyc = {};
  cyc.self = cyc;
  assert.equal(validateDag([cyc, cyc]), false);
}));

test('ui-schema-validator rejects mutually exclusive all/any/leaf condition keys', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0555', () => {
  assert.equal(validateUiCondition({ all: [], any: [] }).ok, false);
  assert.equal(validateUiCondition({ all: [], field: 'a', eq: 1 }).ok, false);
  assert.equal(validateUiCondition({ any: [], truthy: true }).ok, false);
  assert.equal(validateUiCondition({ all: [{ field: 'mode', eq: 'on' }] }).ok, true);
}));

test('net-policy blocks hop-by-hop/framing headers and ignores Object.prototype.method pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0556', () => {
  const blocked = [
    'transfer-encoding',
    'content-length',
    'connection',
    'keep-alive',
    'proxy-connection',
    'te',
    'trailer',
    'upgrade',
  ];
  const input = { 'X-Custom': 'ok' };
  for (const h of blocked) input[h] = 'injected';
  const cleaned = sanitizeNetHeaders(input);
  assert.equal(cleaned['X-Custom'], 'ok');
  for (const h of blocked) {
    assert.equal(cleaned[h], undefined, `expected ${h} stripped`);
  }

  withPatchedObjectProto('method', { value: 'TRACE' }, () => {
    const res = evaluateNetRequest('https://api.example.com/v1/data', {}, {
      httpsHosts: ['api.example.com'],
      userApprovedHttps: [],
      localLoopback: [],
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.method, 'GET');
  });
}));

test('pack-runtime-release parseCliArgs rejects unknown flags and missing or option-like values', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0557', () => {
  assert.throws(
    () => packRuntimeRelease.parseCliArgs(['--unknown-bogus-flag']),
    (err) => err && err.code === 'ERR_UNKNOWN_CLI_FLAG'
  );
  assert.throws(
    () => packRuntimeRelease.parseCliArgs(['--out-dir']),
    (err) => err && err.code === 'ERR_MISSING_CLI_FLAG_VALUE'
  );
  assert.throws(
    () => packRuntimeRelease.parseCliArgs(['--out-dir', '--sign-key']),
    (err) => err && err.code === 'ERR_MISSING_CLI_FLAG_VALUE'
  );
}));

test('build-hub strictly validates SemVer and rejects HTML injection version strings', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0558', () => {
  assert.throws(
    () => buildHub.buildHubFiles({ version: '6.0.4</title><script>alert(1)</script>' }),
    /ERR_INVALID_HOST_PACKAGE_VERSION/
  );
  for (const badVer of ['1.0', 'v6.0.4', '06.0.4', '6.0.4-rc..1', '']) {
    assert.throws(() => buildHub.buildHubFiles({ version: badVer }), /ERR_INVALID_HOST_PACKAGE_VERSION/);
  }
  const okHub = buildHub.buildHubFiles({ version: '6.0.4-rc.1+build.1' });
  const parsedHubManifest = JSON.parse(okHub['hub-manifest.json']);
  assert.equal(parsedHubManifest.hostVersion, '6.0.4-rc.1+build.1');
}));

test('build-runtime hygiene regex distinguishes standalone tags from valid header names and createRequire allowlist is scoped', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0559', (t) => {
  const tagA = 'R' + '20';
  const tagB = 'SEC-' + 'FOO';
  assert.equal(buildRuntime.PUBLIC_HYGIENE_FORBIDDEN_RE.test(`note ${tagA} item`), true);
  assert.equal(buildRuntime.PUBLIC_HYGIENE_FORBIDDEN_RE.test(`note ${tagB} item`), true);
  assert.equal(buildRuntime.PUBLIC_HYGIENE_FORBIDDEN_RE.test('Sec-Fetch-Mode: cors'), false);
  assert.equal(buildRuntime.PUBLIC_HYGIENE_FORBIDDEN_RE.test('sec-act header'), false);

  const root = makeTempDir(t, 'extenra-cr-allow-');
  const allowedPath = path.join(root, 'src', 'runtime', 'main', 'trust-verifier.js');
  const deniedPath = path.join(root, 'src', 'runtime', 'main', 'other-module.js');
  const sample = "'use strict'; const m = require('node:module'); module.exports = m.createRequire(__filename);\n";
  writeFiles(root, {
    'src/runtime/main/trust-verifier.js': sample,
    'src/runtime/main/other-module.js': sample,
  });
  assert.deepEqual(buildRuntime.scanAstZeroDepFile(allowedPath, { rootDir: root }), []);
  const deniedViolations = buildRuntime.scanAstZeroDepFile(deniedPath, { rootDir: root });
  assert.equal(deniedViolations.includes('FORBIDDEN_MEMBER:createRequire'), true);
}));

test('build-remote rejects option-like --out-dir, non-regular pkgPath, and bounds static string expansion', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0560', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0731'], async (t) => {
  assert.throws(() => buildRemote.parseCliArgs(['--out-dir', '--no-addons']));

  const dir = makeTempDir(t, 'extenra-brem-');
  assert.throws(() => buildRemote.readPackageVersion(dir), /ERR_UNSAFE_PACKAGE_JSON_PATH/);

  await t.test('rejects symlink pkgPath', (st) => {
    const symPath = path.join(dir, 'pkg-link.json');
    const targetPath = path.join(dir, 'real-pkg.json');
    fs.writeFileSync(targetPath, '{"version":"6.0.4"}');
    try {
      fs.symlinkSync(targetPath, symPath, 'file');
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        st.skip(`Unprivileged file symlink unavailable (${err.code})`);
        return;
      }
      throw err;
    }
    assert.throws(() => buildRemote.readPackageVersion(symPath), /ERR_UNSAFE_PACKAGE_JSON_PATH/);
  });

  // Chained replaceAll expansion stays bounded and fails closed rather than hanging
  const src = `'use strict';
let s = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
s = s.replaceAll("a", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
s = s.replaceAll("b", "cccccccccccccccccccccccccccccccc");
s = s.replaceAll("c", "dddddddddddddddddddddddddddddddd");
module.exports = function () { return s; };
`;
  const astRes = buildRemote.verifyAddonRendererAst(src, 'bounded.js');
  assert.equal(astRes.ok, true, `Expected safe literal string replace chain to stay bounded and return ok:true, got ${JSON.stringify(astRes)}`);
  assert.deepEqual(astRes.violations, []);
}));

// ============================================================================
// Track C: Main Runtime
// ============================================================================

test('trust-verifier avoids dynamic sandbox modules and main-hook-runner cleans temp dir and rejects port alloc during dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0561', async (t) => {
  const tvSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'runtime', 'main', 'trust-verifier.js'), 'utf8');
  assert.equal(tvSrc.includes('node:' + 'vm'), false);
  assert.equal(tvSrc.includes('compileFunction'), false);

  const rootDir = makeTempDir(t, 'extenra-mh-src-');
  const createdMhDirs = [];
  const origMkdtempSync = fs.mkdtempSync;
  fs.mkdtempSync = function spyMkdtempSync(prefix, options) {
    const dirPath = origMkdtempSync.call(fs, prefix, options);
    if (path.basename(dirPath).startsWith('extenra-mh-')) {
      createdMhDirs.push(dirPath);
    }
    return dirPath;
  };
  t.after(() => {
    fs.mkdtempSync = origMkdtempSync;
  });
  const hookSource = `
    'use strict';
    module.exports = function setup(broker) {
      return {
        dispose() {
          try {
            broker.ports.allocate('127.0.0.1', { preferredPort: 0 });
            throw new Error('UNEXPECTED_ALLOC_SUCCEEDED');
          } catch (err) {
            if (!err || !String(err.message).includes('ERR_MAIN_HOOK_BROKER_DISPOSED')) throw err;
          }
        },
      };
    };
  `;
  const okPluginDir = path.join(rootDir, 'com.example.mhclean');
  const okEntry = path.join(okPluginDir, 'hook.js');
  writeFiles(okPluginDir, { 'hook.js': hookSource });
  const hookSha = trustVerifier.snapshotPluginBundleInMemory(okPluginDir).bundleSha256;
  const manifest = baseManifest({
    pluginId: 'com.example.mhclean',
    trustLevel: 'trusted',
    capabilities: ['mainHook'],
    entry: { mainHookScript: 'hook.js' },
    integrity: { mainHookBundleSha256: hookSha },
  });

  const allocCalls = [];
  const runner = createMainHookRunner({
    pluginsRootDir: rootDir,
    strictTrustPolicy: false,
    portAllocator: {
      allocateForPlugin() {
        allocCalls.push(1);
        return { ok: true, port: 43210 };
      },
    },
  });

  await runner.reconcile(
    [{ pluginId: 'com.example.mhclean', manifest, resolvedEntries: { mainHookScript: okEntry } }],
    { schemaVersion: 2, approved: {} }
  );
  assert.deepEqual(runner.getActivePluginIds(), ['com.example.mhclean']);
  await runner.disposeAll();
  assert.equal(allocCalls.length, 0);

  // Also verify failed load leaves no temp dir behind
  const badPluginDir = path.join(rootDir, 'com.example.mhfail');
  const badEntry = path.join(badPluginDir, 'hook.js');
  writeFiles(badPluginDir, { 'hook.js': "'use strict'; throw new Error('HOOK_LOAD_BOOM');\n" });
  const badManifest = baseManifest({
    pluginId: 'com.example.mhfail',
    trustLevel: 'trusted',
    capabilities: ['mainHook'],
    entry: { mainHookScript: 'hook.js' },
    integrity: { mainHookBundleSha256: trustVerifier.snapshotPluginBundleInMemory(badPluginDir).bundleSha256 },
  });
  await runner.reconcile(
    [{ pluginId: 'com.example.mhfail', manifest: badManifest, resolvedEntries: { mainHookScript: badEntry } }],
    { schemaVersion: 2, approved: {} }
  );
  await runner.disposeAll();

  fs.mkdtempSync = origMkdtempSync;
  assert.ok(createdMhDirs.length >= 2, `Expected >=2 materialized main-hook dirs, got ${createdMhDirs.length}`);
  const leftoverDirs = createdMhDirs.filter((d) => fs.existsSync(d));
  assert.deepEqual(leftoverDirs, []);
}));

test('config-bridge isolates sibling backups, rejects drive-relative backupDir, loops short writes, and verifies stale lock ownership', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0562', async (t) => {
  const dir = makeTempDir(t, 'extenra-cb-');
  const targetA = path.join(dir, 'foo.json');
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(targetA, JSON.stringify({ v: 1 }));
  const siblingBakName = 'foo.json.bar.2026-12-08T00-00-00-000Z.12345678.bak';
  const ownBakName = 'foo.json.2026-12-08T00-00-00-000Z.87654321.bak';
  fs.writeFileSync(path.join(backupDir, siblingBakName), JSON.stringify({ v: 99 }));
  fs.writeFileSync(path.join(backupDir, ownBakName), JSON.stringify({ v: 2 }));

  const bridge = createConfigBridge({
    configScopes: {
      foo: { kind: 'file', path: targetA, backupDir, format: 'json', access: 'rw' },
    },
  });
  const binding = { scopes: [{ scopeId: 'foo', access: 'rw' }] };
  const listed = bridge.listBackupsForPlugin('com.example.cb', binding, 'foo');
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(listed.backups.map((b) => b.fileName), [ownBakName]);

  const restoreSibling = await bridge.restoreBackupForPlugin('com.example.cb', binding, 'foo', { backupFileName: siblingBakName });
  assert.equal(restoreSibling.ok, false);
  assert.equal(restoreSibling.reason, 'ERR_CONFIG_INVALID_BACKUP_NAME');

  // Drive-relative backupDir rejected
  const driveRelBridge = createConfigBridge({
    configScopes: {
      foo: { kind: 'file', path: targetA, backupDir: 'C:relative-backups', format: 'json', access: 'rw' },
    },
  });
  const driveRelRes = driveRelBridge.listBackupsForPlugin('com.example.cb', binding, 'foo');
  assert.equal(driveRelRes.ok, false);

  // Short writeSync loop completes when returning partial byte counts, fails closed when returning 0
  const shortTarget = path.join(dir, 'short.json');
  let writeCalls = 0;
  const partialFs = {
    ...fs,
    writeSync(fd, buf, offset, len, pos) {
      writeCalls += 1;
      return fs.writeSync(fd, buf, offset, Math.min(len, 5), pos);
    },
  };
  const okShort = writeFileScopeSnapshot(
    'short',
    { path: shortTarget, format: 'json', writable: true },
    4096,
    JSON.stringify({ hello: 'world' }),
    {},
    { reservedKeys: new Set(), fsImpl: partialFs }
  );
  assert.equal(okShort.ok, true);
  assert.ok(writeCalls > 1);

  const zeroFs = {
    ...fs,
    writeSync(fd, buf, offset, len, pos) {
      if (buf && buf.toString('utf8').includes('hello')) return 0;
      return fs.writeSync(fd, buf, offset, len, pos);
    },
  };
  const zeroTarget = path.join(dir, 'zero.json');
  const failShort = writeFileScopeSnapshot(
    'short',
    { path: zeroTarget, format: 'json', writable: true },
    4096,
    JSON.stringify({ hello: 'world' }),
    {},
    { reservedKeys: new Set(), fsImpl: zeroFs }
  );
  assert.equal(failShort.ok, false);
  assert.equal(failShort.reason, 'ERR_CONFIG_WRITE_FAILED');
  assert.equal(fs.existsSync(zeroTarget), false);

  // Stale lock owned by a different live PID is NOT reclaimed, even if mtime is old
  const lockTarget = path.join(dir, 'locked.json');
  const lockPath = path.join(dir, '.locked.json.addon-host.lock');
  assert.ok(process.ppid > 0 && process.ppid !== process.pid);
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.ppid, token: 'live-token', ts: Date.now() - 120000 }));
  const oldTime = new Date(Date.now() - 120000);
  fs.utimesSync(lockPath, oldTime, oldTime);
  const blocked = writeFileScopeSnapshot(
    'locked',
    { path: lockTarget, format: 'json', writable: true, staleLockMs: 10 },
    4096,
    JSON.stringify({ a: 1 }),
    {},
    { reservedKeys: new Set(), fsImpl: fs }
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'ERR_CONFIG_LOCK_BUSY');
  assert.ok(fs.existsSync(lockPath));
  fs.unlinkSync(lockPath);
}));

test('config-post-write-rpc fails closed on blank baseUrl and rejects reserved csrfHeader names', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0563', async () => {
  for (const header of ['Transfer-Encoding', 'Content-Length', 'Host', 'Connection', 'Upgrade', 'Te', 'Trailer']) {
    const spec = validatePostWriteRpcSpec({
      rpcPath: '/api/refresh',
      csrfHeader: header,
      moduleSiblingNames: ['host-api.js'],
      baseUrlGetters: ['getBaseUrl'],
      csrfGetters: ['getCsrf'],
    });
    assert.equal(spec, null, `expected ${header} rejected`);
  }

  let portFnCalled = false;
  const spec = validatePostWriteRpcSpec({
    rpcPath: '/api/refresh',
    csrfHeader: 'X-Host-Csrf',
    moduleSiblingNames: ['host-api.js'],
    baseUrlGetters: ['getBaseUrl'],
    portGetters: ['getPort'],
    csrfGetters: ['getCsrf'],
  });
  assert.ok(spec);
  const fakeCache = {
    '/app/main/host-api.js': {
      exports: {
        getBaseUrl: () => '   ',
        getPort: () => {
          portFnCalled = true;
          return 12345;
        },
        getCsrf: () => 'tok',
      },
    },
  };
  const resolved = resolveCachedHostModule(spec, fakeCache, '/app/main/index.js');
  assert.ok(resolved);
  const rpcRes = await invokePostWriteRpc(spec, { cache: fakeCache, mainFilename: '/app/main/index.js' });
  assert.equal(rpcRes.ok, false);
  assert.equal(portFnCalled, false);
}));

test('config-scope-actions rejects unknown access modes and reports ERR_OPEN_EXTERNAL_FAILED on throw', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0564', async () => {
  assert.equal(normalizeScopeActionSpec({ kind: 'server-refresh', method: 'Refresh', access: 'admin' }), null);
  assert.equal(normalizeScopeActionSpec('admin:server-refresh:Refresh'), null);
  assert.equal(normalizeScopeActionSpec({ kind: 'server-refresh', method: 'Refresh', access: 'ro' }).access, 'ro');

  const res = await executeScopeAction({
    scopeId: 'mcp',
    actionId: 'oauthStart',
    actionSpec: { kind: 'oauth-start', method: 'StartOAuth', access: 'rw' },
    baseRpcSpec: {
      protocol: 'http:',
      hostname: '127.0.0.1',
      rpcPath: '/svc/StartOAuth',
      csrfHeader: 'X-Csrf',
      moduleSiblingNames: ['host.js'],
      baseUrlGetters: ['getBaseUrl'],
      csrfGetters: ['getCsrf'],
    },
    payload: { serverName: 'demo', openBrowser: true },
    allowOpenExternal: true,
    openExternalUrl: async () => {
      throw new Error('shell open failed');
    },
    rpcJsonRunner: async () => ({
      ok: true,
      data: { authUrl: 'https://example.com/oauth', mode: 'PLUGIN_AUTH_SIGN_IN_MODE_REDIRECT' },
    }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'ERR_OPEN_EXTERNAL_FAILED');
}));

test('host-self-updater patchLoaderShimVersionAndRuntime rejects forged comment or template-literal shims via AST', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0565', () => {
  const commentOnly = `// hostVersion: "6.0.4", buildSha8: "11111111"\nconst x = 1;\n`;
  const templateShim = 'const s = `hostVersion:"6.0.4",buildSha8:"11111111"`;\n';
  const forgedString = 'const H = { note: "hostVersion:\\"6.0.4\\",buildSha8:\\"11111111\\"" };\n';
  for (const bad of [commentOnly, templateShim, forgedString]) {
    const res = patchLoaderShimVersionAndRuntime(bad, { nextVersion: '6.0.5', nextBuildSha8: '22222222' });
    assert.equal(res.ok, false);
    assert.equal(res.source, null);
  }
}));

test('host-admin-service rejects .cmd traversal, ignores relative PATH entries, and handles synchronous execFile throw', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0566', async (t) => {
  const dir = makeTempDir(t, 'extenra-adm-');
  const relBin = 'rel-bin-dir';
  const hit = isCommandOnPath('node', {
    pathEnv: relBin,
    pathExtEnv: '.EXE;.CMD',
  });
  assert.equal(hit, false);

  const traversalRes = resolveBuildRemoteCommand({
    meta: { cliEntryPath: path.join(dir, '..', '..', 'evil.cmd') },
    pathEnv: '',
  });
  assert.equal(traversalRes.runnable, false);
  assert.equal(traversalRes.cliEntryPath, null);

  const cp = require('node:child_process');
  const cliPath = path.join(dir, 'addon-host.js');
  const metaPath = path.join(dir, 'host-cli-meta.json');
  fs.writeFileSync(cliPath, "'use strict';\n");
  fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: cliPath, nodeExecPath: process.execPath }));
  const origExecFile = cp.execFile;
  cp.execFile = () => {
    throw Object.assign(new Error('sync boom'), { code: 'EACCES' });
  };
  try {
    const svc = createHostAdminService({
      addonsDir: path.join(dir, 'addons'),
      remoteDistDir: path.join(dir, 'remote-dist'),
      hostCliMetaPath: metaPath,
      cliEntryPath: cliPath,
    });
    const rebuildRes = await svc.rebuildRemoteBundle();
    assert.equal(rebuildRes.ok, false);
    assert.equal(rebuildRes.reason, 'ERR_BUILD_REMOTE_EXEC_FAILED');
  } finally {
    cp.execFile = origExecFile;
  }
}));

test('remote-bridge-server enforces Host checks, framing headers, bundle origin rules, separate rate-limit buckets, 413 body limit, and rotateToken epoch CAS', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0567', async (t) => {
  const dir = makeTempDir(t, 'extenra-rbs-');
  const configPath = path.join(dir, 'remote-bridge.json');
  const remoteDist = path.join(dir, 'remote-dist');
  fs.mkdirSync(remoteDist, { recursive: true });
  fs.writeFileSync(path.join(remoteDist, 'antigravity-remote-host.lib.js'), '// host lib\n');
  fs.writeFileSync(
    path.join(remoteDist, 'antigravity-remote-host.user.js'),
    '// ==UserScript==\n// @name Host\n// @version 6.0.4\n// ==/UserScript==\nconsole.log(1);\n'
  );
  fs.writeFileSync(
    path.join(remoteDist, 'antigravity-remote-host.meta.js'),
    '// ==UserScript==\n// @name Host\n// @version 6.0.4\n// ==/UserScript==\n'
  );

  const server = createRemoteBridgeServer({
    configPath,
    remoteDistDir: remoteDist,
    allowLoopbackOrigin: true,
    allowedOrigins: ['https://allowed.example.com'],
  });
  t.after(async () => {
    await server.dispose();
  });
  const started = await server.configure({ enabled: true, bindHost: '127.0.0.1', port: 0 });
  assert.equal(started.ok, true);
  const statusAfterStart = await server.getStatusAsync({ includeSecrets: true });
  const port = statusAfterStart.listeningPort;
  assert.ok(Number.isInteger(port) && port > 0);
  const bundleToken = statusAfterStart.bundleToken || JSON.parse(fs.readFileSync(configPath, 'utf8')).bundleToken;

  // Missing Host -> 403 (via direct handler invocation so Node HTTP parser doesn't intercept with 400)
  let rawHandler = null;
  const handlerServer = createRemoteBridgeServer({
    configPath: path.join(dir, 'nohost-bridge.json'),
    httpModule: {
      createServer(h) {
        rawHandler = h;
        const s = new EventEmitter();
        s.listen = (_p, _h, cb) => { if (cb) cb(); };
        s.address = () => ({ address: '127.0.0.1', port: 44556 });
        s.close = (cb) => { if (cb) cb(); };
        return s;
      },
    },
  });
  t.after(() => handlerServer.dispose());
  await handlerServer.configure({ enabled: true, bindHost: '127.0.0.1', port: 44556 });
  const nhReq = new EventEmitter();
  nhReq.method = 'GET';
  nhReq.url = '/health';
  nhReq.headers = {};
  nhReq.socket = { remoteAddress: '127.0.0.1' };
  const nhRes = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    writeHead(c, hdrs) {
      this.statusCode = c;
      for (const [k, v] of Object.entries(hdrs || {})) this.headers[k.toLowerCase()] = v;
    },
    end() {},
  };
  await rawHandler(nhReq, nhRes);
  assert.equal(nhRes.statusCode, 403);
  assert.equal(nhRes.headers['x-frame-options'], 'DENY');
  assert.equal(nhRes.headers['content-security-policy'], "frame-ancestors 'none'");

  // IPv6 loopback allowed when allowLoopbackOrigin is true
  const ipv6Res = await httpRequestRaw({
    port,
    path: '/v1/status',
    headers: { Host: `127.0.0.1:${port}`, Origin: 'http://[::1]:8080', Authorization: `Bearer wrong` },
  });
  assert.equal(ipv6Res.statusCode, 401);

  // Arbitrary chrome-extension origin rejected on /bundle/
  const extRes = await httpRequestRaw({
    port,
    path: `/bundle/${bundleToken}/antigravity-remote-host.lib.js`,
    headers: { Host: `127.0.0.1:${port}`, Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' },
  });
  assert.equal(extRes.statusCode, 403);
  assert.equal(extRes.headers['x-frame-options'], 'DENY');
  assert.equal(extRes.headers['content-security-policy'], "frame-ancestors 'none'");

  // OPTIONS preflight includes framing protection headers
  const optRes = await httpRequestRaw({
    port,
    method: 'OPTIONS',
    path: `/bundle/${bundleToken}/antigravity-remote-host.lib.js`,
    headers: { Host: `127.0.0.1:${port}`, Origin: 'https://allowed.example.com' },
  });
  assert.equal(optRes.headers['x-frame-options'], 'DENY');
  assert.equal(optRes.headers['content-security-policy'], "frame-ancestors 'none'");

  // Body > 512 KiB returns 413
  const tok = JSON.parse(fs.readFileSync(configPath, 'utf8')).token;
  const bigBody = Buffer.alloc(512 * 1024 + 64, 0x61);
  const res413 = await httpRequestRaw({
    port,
    method: 'POST',
    path: '/v1/settings/write',
    headers: {
      Host: `127.0.0.1:${port}`,
      Authorization: `Bearer ${tok}`,
      'Content-Type': 'application/json',
      'Content-Length': String(bigBody.length),
    },
    body: bigBody,
  });
  assert.equal(res413.statusCode, 413);

  // Separate 'bundle' vs 'api' rate-limit buckets: exhausting 'bundle' does not block 'api'
  for (let i = 0; i < 21; i += 1) {
    await httpRequestRaw({
      port,
      path: `/bundle/${'0'.repeat(48)}/antigravity-remote-host.lib.js`,
      headers: { Host: `127.0.0.1:${port}` },
    });
  }
  const bundleRl = await httpRequestRaw({
    port,
    path: `/bundle/${'0'.repeat(48)}/antigravity-remote-host.lib.js`,
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(bundleRl.statusCode, 429);
  const apiStatus = await httpRequestRaw({
    port,
    path: '/v1/status',
    headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${tok}` },
  });
  assert.notEqual(apiStatus.statusCode, 429);

  // rotateToken() sync vs rotateTokenAsync() concurrent epoch CAS prevents stale overwrite
  const asyncRotate = server.rotateTokenAsync();
  const syncRotate = server.rotateToken();
  const asyncRes = await asyncRotate;
  const latestCfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(syncRotate.ok, true);
  assert.equal(asyncRes.ok, true);
  assert.equal(typeof latestCfg.token, 'string');
  assert.equal(latestCfg.token.length >= 32, true);
  assert.equal(latestCfg.token, syncRotate.status.token);
  assert.equal(latestCfg.bundleToken, syncRotate.status.bundleToken);
  assert.equal(asyncRes.status.token, syncRotate.status.token);
  assert.equal(asyncRes.status.bundleToken, syncRotate.status.bundleToken);
}));

test('remote-bridge-server validates Host when configured for wildcard bind host', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0568', async (t) => {
  const dir = makeTempDir(t, 'extenra-rbs-wild-');
  let capturedHandler = null;
  const fakeHttp = {
    createServer(handler) {
      capturedHandler = handler;
      const srv = new EventEmitter();
      srv.listen = (_port, _host, cb) => { if (cb) cb(); };
      srv.address = () => ({ address: '0.0.0.0', port: 44555 });
      srv.close = (cb) => { if (cb) cb(); };
      return srv;
    },
  };
  const server = createRemoteBridgeServer({
    configPath: path.join(dir, 'bridge.json'),
    httpModule: fakeHttp,
  });
  t.after(() => server.dispose());
  const cfg = await server.configure({ enabled: true, bindHost: '0.0.0.0', port: 44555 });
  assert.equal(cfg.ok, true);
  assert.ok(capturedHandler);

  const req = new EventEmitter();
  req.method = 'GET';
  req.url = '/v1/status';
  req.headers = { host: 'evil.example.com:44555' };
  req.socket = { remoteAddress: '127.0.0.1' };
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    writeHead(code, hdrs) { this.statusCode = code; Object.assign(this.headers, hdrs || {}); },
    end() {},
  };
  await capturedHandler(req, res);
  assert.equal(res.statusCode, 403);
}));

test('net-fetch-broker strips framing/hop-by-hop headers and ignores Object.prototype.method pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0569', async () => {
  const captured = [];
  const fakeHttps = {
    request(opts, cb) {
      captured.push(opts);
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.destroy = () => {};
      req.write = () => {};
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.statusMessage = 'OK';
        res.headers = { 'content-type': 'text/plain' };
        cb(res);
        res.emit('data', Buffer.from('ok'));
        res.emit('end');
      };
      return req;
    },
  };
  const broker = createNetFetchBroker({
    httpsModule: fakeHttps,
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  const netBinding = {
    pluginId: 'com.example.net',
    httpsHosts: ['api.example.com'],
    userApprovedHttps: [],
    localLoopback: [],
    secretHeaders: {},
    maxResponseBytes: 4096,
  };
  await withPatchedObjectProto('method', { value: 'TRACE' }, async () => {
    const blockedRes = await broker.fetchForPlugin(netBinding, 'https://api.example.com/ping', {
      headers: {
        'X-Ok': '1',
        'Transfer-Encoding': 'chunked',
      },
    });
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.reason, 'ERR_NET_FORBIDDEN_HEADER');

    const okRes = await broker.fetchForPlugin(netBinding, 'https://api.example.com/ping', {
      headers: { 'X-Ok': '1' },
    });
    assert.equal(okRes.ok, true);
  });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].method, 'GET');
  for (const h of ['transfer-encoding', 'content-length', 'connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'upgrade']) {
    assert.equal(captured[0].headers[h], undefined, `expected ${h} omitted`);
  }
}));

test('update-manager round-trips 728 KB state file and guards concurrent checks with epoch', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0570', async (t) => {
  const dir = makeTempDir(t, 'extenra-um-');
  const statePath = path.join(dir, 'update-state.json');
  const bigPlugins = {};
  for (let i = 0; i < 65; i += 1) {
    bigPlugins[`com.example.plugin-${i}`] = {
      status: 'up-to-date',
      notes: 'n'.repeat(11000),
    };
  }
  const bigJson = JSON.stringify({ schemaVersion: 1, plugins: bigPlugins });
  assert.ok(Buffer.byteLength(bigJson, 'utf8') > 700 * 1024);
  fs.writeFileSync(statePath, bigJson);

  let releaseSlowCheck;
  let signalEntered;
  const enteredSlowCheck = new Promise((resolve) => {
    signalEntered = resolve;
  });
  let fetchCount = 0;
  const um = createUpdateManager({
    hostDataDir: dir,
    updateStatePath: statePath,
    hostVersion: '6.0.4',
    profile: {
      update: {
        hostRepo: 'jaeseongs95/extenra',
      },
    },
    fetchJson: async () => {
      fetchCount += 1;
      if (fetchCount === 1) {
        signalEntered();
        return new Promise((resolve) => {
          releaseSlowCheck = () => resolve({ ok: true, status: 200, data: { tag_name: 'v6.0.5', assets: [] } });
        });
      }
      return { ok: true, status: 200, data: { tag_name: 'v6.0.6', assets: [] } };
    },
  });
  t.after(() => um.dispose());

  const cached = um.getCachedState();
  assert.equal(Object.keys(cached.plugins).length, 65);

  const slowPromise = um.checkAllUpdates();
  const timedOut = await Promise.race([
    enteredSlowCheck.then(() => false),
    new Promise((resolve) => setTimeout(() => resolve(true), 2000)),
  ]);
  assert.equal(timedOut, false, 'Expected slow check to enter fetchJson');
  const midState = um.getCachedState();
  assert.equal(Object.keys(midState.plugins).length, 65);
  assert.equal(typeof releaseSlowCheck, 'function', 'Expected releaseSlowCheck callback to be captured');
  releaseSlowCheck();
  const slowRes = await slowPromise;
  assert.equal(slowRes.ok, true);
  assert.equal(fetchCount, 1);
  assert.deepEqual(um.getCachedState().plugins, {});
  um.dispose();
}));

test('secrets-vault fails closed on corrupted entries and setSecretAsync performs zero sync fs calls', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0571', async (t) => {
  const dir = makeTempDir(t, 'extenra-sv-');
  const vaultPath = path.join(dir, 'secrets-vault.json');
  fs.writeFileSync(
    vaultPath,
    JSON.stringify({ schemaVersion: 1, plugins: { 'com.example.sv': { API_KEY: { bad: true } } } })
  );
  const corruptVault = createSecretsVault({
    vaultPath,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => b.toString('utf8'),
    },
  });
  const res = corruptVault.hasSecret('com.example.sv', { keys: ['API_KEY'] }, 'API_KEY');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'ERR_SECRETS_VAULT_CORRUPTED');
  assert.equal(fs.existsSync(vaultPath), true);

  // Zero sync fs calls in setSecretAsync using real fs (spying on *Sync methods)
  const asyncVaultPath = path.join(dir, 'async-vault.json');
  const syncHits = [];
  const savedSyncs = [];
  for (const name of Object.keys(fs)) {
    if (name.endsWith('Sync') && typeof fs[name] === 'function') {
      const orig = fs[name];
      savedSyncs.push([name, orig]);
      fs[name] = function spiedSync(...args) {
        syncHits.push(name);
        return orig.apply(this, args);
      };
    }
  }
  const asyncVault = createSecretsVault({
    vaultPath: asyncVaultPath,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
    },
  });
  try {
    const setRes = await asyncVault.setSecretAsync('com.example.sv', { keys: ['TOKEN'] }, 'TOKEN', 'secret-val');
    assert.equal(setRes.ok, true);
    assert.deepEqual(syncHits, []);
  } finally {
    for (const [name, orig] of savedSyncs) fs[name] = orig;
  }
}));

test('trusted-asset-verifier rejects conflicting duplicate sums, non-string PEM, non-sha256 digest, and accepts Uint8Array', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0572', () => {
  const sumA = 'a'.repeat(64);
  const sumB = 'b'.repeat(64);
  const sumsMap = parseSha256SumsText(`${sumA}  app.tgz\n${sumB}  app.tgz\n`);
  assert.equal(sumsMap.has('app.tgz'), false);

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  const payload = new Uint8Array(Buffer.from('verified-payload', 'utf8'));
  const sig = new Uint8Array(crypto.sign(null, payload, privateKey));
  assert.equal(verifyEd25519Signature(payload, sig, pubPem), true);
  assert.equal(verifyEd25519Signature(payload, sig, { pem: pubPem }), false);

  const md5Check = checkGitHubAssetDigest(payload, { digest: 'md5:d41d8cd98f00b204e9800998ecf8427e' });
  assert.equal(md5Check.ok, false);
}));

test('update-survival-hook omits invalid prevAsarSha and restores _load only when still current', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0573', (t) => {
  const dir = makeTempDir(t, 'extenra-ush-');
  const cliEntry = path.join(dir, 'addon-host.js');
  const metaPath = path.join(dir, 'host-cli.json');
  const extNodeDir = path.join(dir, 'bin');
  const extNodeBin = path.join(extNodeDir, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.mkdirSync(extNodeDir, { recursive: true });
  fs.writeFileSync(extNodeBin, 'stub-node-binary\n');
  fs.writeFileSync(cliEntry, "'use strict';\n");
  fs.writeFileSync(
    metaPath,
    JSON.stringify({
      cliEntryPath: cliEntry,
      nodeExecPath: extNodeBin,
      lastPatchedAsarSha256: 'not-a-valid-sha256',
    })
  );
  const spawned = [];
  const origLoad = function origLoad() {};
  const foreignLoad = function foreignLoad() {};
  const fakeModuleApi = { _load: origLoad };
  const hook = createUpdateSurvivalHook({
    hostDataDir: dir,
    platform: 'linux',
    moduleApi: fakeModuleApi,
    sleepSyncFn: () => {},
    updateSurvival: { updaterModule: 'fake-updater', method: 'quitAndInstall', platforms: ['linux'], ackTimeoutMs: 5 },
    spawnFn: (cmd, args) => {
      spawned.push({ cmd, args });
      const ackIdx = args.indexOf('--ack-file');
      if (ackIdx >= 0 && args[ackIdx + 1]) {
        fs.writeFileSync(args[ackIdx + 1], 'READY:ok\n', 'utf8');
      }
      return { unref() {}, on() {}, once() {} };
    },
  });
  assert.equal(hook.install(), true);
  assert.notEqual(fakeModuleApi._load, origLoad);
  // Replace _load with a foreign wrapper; dispose must not clobber it
  fakeModuleApi._load = foreignLoad;
  hook.dispose();
  assert.equal(fakeModuleApi._load, foreignLoad);

  const spawnedOk = hook.trySpawnHandoffHelper();
  assert.equal(spawnedOk, true);
  assert.equal(spawned.length, 1, 'Expected handoff helper spawn');
  assert.equal(spawned[0].args.includes('--prev-bundle-sha'), false);
  const ackIdx = spawned[0].args.indexOf('--ack-file');
  if (ackIdx >= 0 && spawned[0].args[ackIdx + 1]) {
    fs.rmSync(spawned[0].args[ackIdx + 1], { force: true });
  }
}));

test('renderer-injector deduplicates attachWebContents listeners and cleans up on dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0574', () => {
  const wc = new EventEmitter();
  wc.id = 42;
  wc.isDestroyed = () => false;
  wc.getURL = () => 'http://127.0.0.1/index.html';
  wc.executeJavaScript = async () => null;
  wc.executeJavaScriptInIsolatedWorld = async () => null;
  wc.session = { isPersistent: () => true };
  wc.on = wc.addListener.bind(wc);

  const inj = createRendererInjector({
    hostVersion: '6.0.4',
    buildSha8: '12345678',
    profile: { patchMarker: 'EXTENRA_TEST', allowedOrigins: ['http://127.0.0.1'] },
    originResolver: {
      isSessionAllowed: () => true,
      isAllowedOrigin: () => true,
      isAllowedUrl: () => true,
      clearWebContents: () => {},
    },
    planProvider: () => ({ active: [], disabled: [], rejected: [] }),
    policyProvider: () => ({ schemaVersion: 2, approved: {} }),
  });

  inj.attachWebContents(wc);
  const listenerCountBefore = wc.listenerCount('did-finish-load') + wc.listenerCount('destroyed');
  inj.attachWebContents(wc);
  const listenerCountAfter = wc.listenerCount('did-finish-load') + wc.listenerCount('destroyed');
  assert.equal(listenerCountAfter, listenerCountBefore);

  inj.dispose();
  assert.equal(wc.listenerCount('did-finish-load'), 0);
  assert.equal(wc.listenerCount('destroyed'), 0);
}));

// ============================================================================
// Track D: Adapters / Profiles
// ============================================================================

test('fs-safety sanitizeChildSpawnEnv strips loader/cert/python vars case-insensitively and rename retry survives Atomics.wait throw', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0575', (t) => {
  const clean = sanitizeChildSpawnEnv({
    PATH: '/usr/bin',
    LD_AUDIT: '/tmp/a.so',
    ld_audit: '/tmp/b.so',
    LD_PROFILE: 'x',
    DYLD_FALLBACK_LIBRARY_PATH: '/tmp',
    DYLD_FALLBACK_FRAMEWORK_PATH: '/tmp',
    SSL_CERT_DIR: '/tmp/certs',
    PYTHONHOME: '/tmp/py',
    PYTHONPATH: '/tmp/pylib',
    KEEP_ME: 'yes',
  });
  assert.equal(Object.getPrototypeOf(clean), null);
  assert.equal(clean.KEEP_ME, 'yes');
  for (const k of [
    'LD_AUDIT',
    'ld_audit',
    'LD_PROFILE',
    'DYLD_FALLBACK_LIBRARY_PATH',
    'DYLD_FALLBACK_FRAMEWORK_PATH',
    'SSL_CERT_DIR',
    'PYTHONHOME',
    'PYTHONPATH',
  ]) {
    assert.equal(k in clean, false, `expected ${k} stripped`);
  }

  const dir = makeTempDir(t, 'extenra-ren-');
  const src = path.join(dir, 'a.tmp');
  const dst = path.join(dir, 'b.json');
  fs.writeFileSync(src, 'data');
  const origWait = Atomics.wait;
  Atomics.wait = () => {
    throw new Error('wait-unsupported');
  };
  let attempts = 0;
  try {
    renameWithTransientRetrySync(src, dst, {
      retryCount: 2,
      fsImpl: {
        renameSync(from, to) {
          attempts += 1;
          if (attempts === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
          fs.renameSync(from, to);
        },
      },
    });
  } finally {
    Atomics.wait = origWait;
  }
  assert.equal(attempts, 2);
  assert.equal(fs.readFileSync(dst, 'utf8'), 'data');
}));

test('fs-lock-atomic releases non-normalized paths, runs enqueueLockPathOp async-only, guards stale reclaim identity, and records diagnostics', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0576', async (t) => {
  const dir = makeTempDir(t, 'extenra-lock-');
  const lockPath = path.join(dir, 'sample.lock');
  const nonNormPath = path.join(dir, '.', 'sub', '..', 'sample.lock');
  const acq = acquireExclusiveLockDetailed(lockPath, 30000);
  assert.equal(acq.ok, true);
  releaseExclusiveLock(nonNormPath, acq.token);
  assert.equal(fs.existsSync(lockPath), false);

  const syncCalls = [];
  const origExists = fs.existsSync;
  fs.existsSync = (...a) => {
    syncCalls.push('existsSync');
    return origExists.apply(fs, a);
  };
  try {
    await enqueueLockPathOp(lockPath, async () => {
      await Promise.resolve();
      return 'ok';
    });
  } finally {
    fs.existsSync = origExists;
  }
  assert.deepEqual(syncCalls, []);

  // Backdated owner.json with live PID prevents stale reclaim; dead PID allows reclaim
  fs.mkdirSync(lockPath);
  const ownerFile = path.join(lockPath, 'owner.json');
  const old = new Date(Date.now() - 120000);
  fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, token: 'stay-alive', createdAtMs: Date.now() - 120000 }));
  fs.utimesSync(ownerFile, old, old);
  fs.utimesSync(lockPath, old, old);
  const blocked = acquireExclusiveLockDetailed(lockPath, 10, { retryDelaysMs: [1] });
  assert.equal(blocked.ok, false);
  fs.writeFileSync(ownerFile, JSON.stringify({ pid: 99999999, token: 'dead-owner', createdAtMs: Date.now() - 120000 }));
  fs.utimesSync(ownerFile, old, old);
  fs.utimesSync(lockPath, old, old);
  const reclaimed = acquireExclusiveLockDetailed(lockPath, 10, { retryDelaysMs: [1] });
  assert.equal(reclaimed.ok, true);
  releaseExclusiveLock(lockPath, reclaimed.token);

  // Diagnostics ring buffer returns snapshot array
  const badRes = acquireExclusiveLockDetailed('C:relative.lock', 1000);
  assert.equal(badRes.ok, false);
  assert.equal(Array.isArray(getLockDiagnostics()), true);
}));

test('host-loader-builder keeps long Korean and ASCII home paths under 4096 bytes and fails closed when exceeded', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0577', () => {
  const fsRoot = path.parse(process.cwd()).root;
  const makeShim = (homeDir) =>
    buildHostLoaderScriptSource(
      {
        HOME_DIR: homeDir,
        HOST_DATA_DIR: path.join(homeDir, '.extenra'),
        RUNTIME_DIR: path.join(homeDir, '.extenra', 'runtime'),
        LOADER_SCRIPT_PATH: path.join(homeDir, '.extenra', 'addon-host-loader.js'),
        PLUGINS_DIR: path.join(homeDir, '.extenra', 'plugins'),
      },
      antigravityProfile.ANTIGRAVITY_HOST_PROFILE,
      {
        hostVersion: '6.0.4',
        buildSha8: '12345678',
        runtimeEntryDir: path.join(homeDir, '.extenra', 'runtime', '12345678'),
      }
    );

  for (const home of [
    path.join(fsRoot, 'Users', '한'.repeat(120)),
    path.join(fsRoot, 'Users', '한'.repeat(200)),
    path.join(fsRoot, 'Users', 'a'.repeat(300)),
  ]) {
    const src = makeShim(home);
    assert.ok(Buffer.byteLength(src, 'utf8') < 4096, `shim exceeded 4096 bytes for len=${home.length}`);
  }

  assert.throws(
    () =>
      buildHostLoaderScriptSource(
        {
          HOME_DIR: path.join(fsRoot, 'Users', '한'.repeat(800)),
          HOST_DATA_DIR: path.join(fsRoot, 'Users', '한'.repeat(800)),
          RUNTIME_DIR: path.join(fsRoot, 'Other', '가'.repeat(800)),
          LOADER_SCRIPT_PATH: path.join(fsRoot, 'Loader', 'loader.js'),
          PLUGINS_DIR: path.join(fsRoot, 'Plugins', '나'.repeat(800)),
        },
        antigravityProfile.ANTIGRAVITY_HOST_PROFILE,
        {
          hostVersion: '6.0.4',
          buildSha8: '12345678',
          runtimeEntryDir: path.join('C:', 'Runtime', '다'.repeat(800)),
        }
      ),
    (err) => err && err.code === 'ERR_LOADER_SHIM_SIZE_EXCEEDED'
  );
}));

test('electron-host-lifecycle-port parses relative custom-rt/buildSha RUNTIME_DIR loader shims', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0578', (t) => {
  const dir = makeTempDir(t, 'extenra-ehl-');
  const stubContent = "'use strict';\n";
  const stubSha = crypto.createHash('sha256').update(stubContent, 'utf8').digest('hex');
  const fileHashes = {
    'main/init-main.js': stubSha,
    'preload/preload-bridge.cjs': stubSha,
    'renderer/kernel-bundle.cjs': stubSha,
    'tools/build-remote-cli.cjs': stubSha,
  };
  const canonical = Object.keys(fileHashes)
    .sort()
    .map((k) => `${k}\0${fileHashes[k]}\n`)
    .join('');
  const buildSha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const buildSha8 = buildSha256.slice(0, 8);
  const runtimeDir = path.join(dir, 'custom-rt', buildSha8);
  fs.mkdirSync(path.join(runtimeDir, 'main'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'preload'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, 'build-manifest.json'), JSON.stringify({ schemaVersion: 1, buildSha8, buildSha256, files: fileHashes }));
  fs.writeFileSync(path.join(runtimeDir, 'main', 'init-main.js'), stubContent);
  fs.writeFileSync(path.join(runtimeDir, 'preload', 'preload-bridge.cjs'), stubContent);
  fs.writeFileSync(path.join(runtimeDir, 'renderer', 'kernel-bundle.cjs'), stubContent);
  fs.writeFileSync(path.join(runtimeDir, 'tools', 'build-remote-cli.cjs'), stubContent);
  const loaderPath = path.join(dir, 'loader.cjs');
  fs.writeFileSync(
    loaderPath,
    `'use strict';const H={hostVersion:"6.0.4",buildSha8:${JSON.stringify(buildSha8)}};const RUNTIME_DIR=require('node:path').resolve(__dirname,${JSON.stringify(`custom-rt/${buildSha8}`)});module.exports={H,RUNTIME_DIR};\n`
  );
  const port = createElectronHostLifecyclePort({ distRuntimeDir: runtimeDir });
  const diag = port.diagnoseHost({
    activeProfile: antigravityProfile.ANTIGRAVITY_HOST_PROFILE,
    paths: {
      APP_ASAR_PATH: path.join(dir, 'missing.asar'),
      LOADER_SCRIPT_PATH: loaderPath,
      RUNTIME_DIR: path.join(dir, 'custom-rt'),
      HOST_DATA_DIR: dir,
    },
  });
  assert.equal(diag.installedBuildSha8, buildSha8);
  assert.equal(diag.loaderScriptPresent, true);
  assert.equal(diag.stagedRuntimePresent, true);
}));

test('asar-patcher rejects empty/MD5 integrity, fails closed on null index.json, and does not unlink hardlinked orig metadata', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0579', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0732'], async (t) => {
  const emptyCheck = verifyAllAsarIntegrity({
    integrityMap: new Map([['a.js', {}]]),
    fileMap: new Map([['a.js', Buffer.from('abc')]]),
  });
  assert.equal(emptyCheck, false);

  const md5Check = verifyAllAsarIntegrity({
    integrityMap: new Map([['a.js', { algorithm: 'MD5', hash: '900150983cd24fb0d6963f7d28e17f72' }]]),
    fileMap: new Map([['a.js', Buffer.from('abc')]]),
  });
  assert.equal(md5Check, false);

  const dir = makeTempDir(t, 'extenra-asar-');
  const backupsDir = path.join(dir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  fs.writeFileSync(path.join(backupsDir, 'index.json'), 'null');
  const idx = readBackupIndex(backupsDir);
  assert.equal(idx.corrupted, true);

  // Hardlinked .orig.json must not be unlinked during pruneBackups
  await t.test('preserves hardlinked orig metadata during pruneBackups', (st) => {
    const origFile = path.join(backupsDir, 'v1.orig');
    const origMeta = path.join(backupsDir, 'v1.orig.json');
    const hardlinkPeer = path.join(dir, 'peer.orig.json');
    fs.writeFileSync(origFile, 'orig-bytes-1');
    fs.writeFileSync(origMeta, JSON.stringify({ sha256: 'a'.repeat(64) }));
    const origFile2 = path.join(backupsDir, 'v2.orig');
    fs.writeFileSync(origFile2, 'orig-bytes-2');
    fs.writeFileSync(path.join(backupsDir, 'v2.orig.json'), JSON.stringify({ sha256: 'b'.repeat(64) }));
    try {
      fs.linkSync(origMeta, hardlinkPeer);
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        st.skip(`Hardlink unavailable (${err.code})`);
        return;
      }
      throw err;
    }
    pruneBackups(backupsDir, { pinnedShas: [], activeOrigSha256: null, activeBackupPath: null }, 1);
    assert.equal(fs.existsSync(origMeta), true);
  });
}));

test('update-reconciler rejects hardlinked node binary, fails closed on corrupt state, and stays decoupled from concrete profile', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0580', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0733'], async (t) => {
  const dir = makeTempDir(t, 'extenra-ur-');
  await t.test('rejects hardlinked preferredNodePath', (st) => {
    const nodeBin = path.join(dir, 'node.exe');
    const nodePeer = path.join(dir, 'node-peer.exe');
    fs.writeFileSync(nodeBin, 'binary-stub');
    try {
      fs.linkSync(nodeBin, nodePeer);
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        st.skip(`Hardlink unavailable (${err.code})`);
        return;
      }
      throw err;
    }
    const found = resolveExternalNodeExecutable({
      preferredNodePath: nodeBin,
      appExecutablePath: path.join(dir, 'app', 'app.exe'),
      asarPath: path.join(dir, 'app', 'resources', 'app.asar'),
    });
    assert.notEqual(found.nodePath, nodeBin);
  });

  const statePath = path.join(dir, 'reconcile-state.json');
  fs.writeFileSync(statePath, '{ broken');
  const rec = reconcileElectronHost(
    {
      paths: {
        HOST_DATA_DIR: dir,
        RECONCILE_STATE_PATH: statePath,
        APP_ASAR_PATH: path.join(dir, 'app.asar'),
      },
      profile: antigravityProfile.ANTIGRAVITY_HOST_PROFILE,
    },
    {
      getHostStatus: () => ({ asarPresent: true, asarState: 'unpatched' }),
      diagnoseHost: () => ({ asarPresent: true, asarState: 'unpatched' }),
    }
  );
  assert.equal(rec.ok, false);
  assert.equal(rec.reason, 'ERR_RECONCILE_STATE_CORRUPTED');

  const urSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'electron', 'update-reconciler.js'), 'utf8');
  assert.equal(urSrc.includes('ANTIGRAVITY_HOST_PROFILE'), false);
}));

test('env-launcher-transport sanitizes dangerous vars from spawned child environment', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0581', async (t) => {
  const dir = makeTempDir(t, 'extenra-elt-');
  const echoScript = path.join(dir, 'echo-env.cjs');
  const bootScript = path.join(dir, 'boot.cjs');
  fs.writeFileSync(bootScript, "'use strict';\n", 'utf8');
  fs.writeFileSync(echoScript, "'use strict'; process.stdout.write(JSON.stringify(process.env));\n", 'utf8');
  const transport = createEnvLauncherTransport();
  assert.equal(typeof transport.scrubOwnRequireFromNodeOptions, 'function');
  const child = transport.launchUnpackaged({
    electronExecPath: process.execPath,
    appArgs: [echoScript],
    bootstrapFilePath: bootScript,
    env: {
      PATH: process.env.PATH || '',
      LD_AUDIT: '/tmp/evil.so',
      COMSPEC: 'C:\\evil.exe',
      NODE_OPTIONS: '--require /tmp/evil.cjs --no-deprecation',
      KEEP_ME: 'yes',
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  assert.equal(exitCode, 0, `Child failed: ${stderr}`);
  const childEnv = JSON.parse(stdout);
  assert.equal(childEnv.KEEP_ME, 'yes');
  assert.equal(childEnv.LD_AUDIT, undefined);
  assert.equal(childEnv.COMSPEC, undefined);
  assert.equal(String(childEnv.NODE_OPTIONS || '').includes('/tmp/evil.cjs'), false);
  assert.equal(String(childEnv.NODE_OPTIONS || '').includes('--no-deprecation'), true);
}));

test('antigravity profile anchor fits byte headroom without existsSync or empty catch blocks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0582', () => {
  const delta = Buffer.byteLength(antigravityProfile.MAIN_ANCHOR_REPLACEMENT, 'utf8') -
    Buffer.byteLength(antigravityProfile.MAIN_ANCHOR_TARGET, 'utf8');
  assert.ok(delta > 0 && delta < 4096);
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'profiles', 'antigravity.js'), 'utf8');
  assert.equal(src.includes('existsSync'), false);
  assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*}/.test(src), false);
}));

// ============================================================================
// Track E: Renderer
// ============================================================================

test('promise-safe shadowThenableDeep handles cycles, enforces depth > 32, and defends frozen/Proxy objects', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0583', () => {
  const cyc = { name: 'root' };
  cyc.self = cyc;
  const shadowed = shadowThenableDeep(cyc);
  assert.equal(shadowed.then, undefined);
  assert.equal(shadowed.self.then, undefined);

  let deep = { leaf: true };
  for (let i = 0; i < 35; i += 1) {
    deep = { child: deep };
  }
  assert.throws(() => shadowThenableDeep(deep), /ERR_THENABLE_SHADOW_DEPTH/);

  const frozen = Object.freeze({ ok: true });
  const safeFrozen = shadowThenableOnResolvedValue(frozen);
  assert.equal(safeFrozen.then, undefined);

  // Proxy with own then getter / lying descriptor is wrapped safely
  const raw = { a: 1 };
  const lyingProxy = new Proxy(raw, {
    getOwnPropertyDescriptor(target, prop) {
      if (prop === 'then') return { get: () => () => 'pwn', enumerable: true, configurable: true };
      return Object.getOwnPropertyDescriptor(target, prop);
    },
    get(target, prop) {
      if (prop === 'then') return () => 'pwn';
      return target[prop];
    },
  });
  const masked = shadowThenableOnResolvedValue(lyingProxy);
  assert.equal(masked.then, undefined);
}));

test('style-manager blocks escape selectors and external/data URLs while allowing local #url and suffixing keyframes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0584', () => {
  for (const badCss of [
    ':host + div { color: red; }',
    ':host ~ div { color: red; }',
    ':host-context(.dark) { color: red; }',
    '@media screen { :host + div { color: red; } }',
    '.a { background: url(https://evil.example/a.png); }',
    '.a { background: url(data:image/svg+xml,<svg/>); }',
  ]) {
    const check = validateSafeCssText(badCss);
    assert.equal(check.ok, false, `expected blocked CSS: ${badCss}`);
  }
  const localUrl = validateSafeCssText('.a { clip-path: url(#my-clip); }');
  assert.equal(localUrl.ok, true);

  const scoped = scopeCssToOwner('@keyframes pulse { from { opacity: 0; } to { opacity: 1; } } .x { animation: pulse 1s; }', 'com.example.ui');
  assert.equal(/@keyframes\s+pulse-[a-z0-9_-]+/i.test(scoped), true, scoped);
}));

test('primordials reportSafeWarn uses boot-captured console.warn even after live replacement', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0585', () => {
  const origWarn = console.warn;
  const capturedBoot = [];
  const capturedLive = [];
  const modPath = require.resolve('../../src/runtime/renderer/primordials');
  const prevCached = require.cache[modPath];
  console.warn = (...args) => capturedBoot.push(args.join(' '));
  let freshPrims;
  try {
    delete require.cache[modPath];
    freshPrims = require(modPath);
  } finally {
    require.cache[modPath] = prevCached;
  }
  console.warn = (...args) => capturedLive.push(args.join(' '));
  try {
    const ok = freshPrims.reportSafeWarn('unit-tag', new Error('boom'));
    assert.equal(ok, true);
    assert.equal(capturedBoot.length, 1);
    assert.equal(capturedLive.length, 0);
  } finally {
    console.warn = origWarn;
  }
}));

test('storage-v3 treats NaN expiry entries as expired during hydrateBucket', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0586', async () => {
  const storage = createStorageV3();
  storage.hydrateBucket('com.example.st', {
    badKey: { v: 'stale', exp: Number.NaN },
    goodKey: { v: 'fresh', exp: Date.now() + 60000 },
  });
  const handle = storage.createPluginStorage('com.example.st', {}, () => {});
  assert.equal(await handle.get('badKey'), undefined);
  assert.equal(await handle.get('goodKey'), 'fresh');
}));

test('context-v3 lifecycle.setTimeout avoids null IDs and handles synchronous timer callback throw safely', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0587', () => {
  const timers = {
    setTimeout(fn) {
      fn();
      return 77;
    },
    clearTimeout() {},
    setInterval() { return 88; },
    clearInterval() {},
  };
  const doc = createFakeDomDocument();
  const win = { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval };
  const ctx = createAddonContextV3({
    doc,
    win,
    pluginMeta: baseManifest({ pluginId: 'com.example.ctx' }),
    addDisposer: () => {},
    assertActive: () => {},
    runSafe: (fn) => {
      try {
        return fn();
      } catch (_err) {
        return undefined;
      }
    },
    storageV3: createStorageV3(win, {}),
    eventBus: createEventBus({}),
    themeAndI18n: {
      getSnapshot: () => ({ mode: 'dark' }),
      buildTokenCss: () => '',
      createThemeHandle: () => ({ get: () => ({ mode: 'dark' }), onDidChange: () => () => {} }),
      createI18nHandle: () => ({ getLocale: () => 'en', t: (k) => k, onDidChange: () => () => {} }),
      onLocaleDidChange: () => () => {},
    },
  });
  assert.doesNotThrow(() => {
    const id = ctx.lifecycle.setTimeout(() => {
      throw new Error('sync timer boom');
    }, 0);
    assert.notEqual(id, null);
  });
}));

test('event-bus absorbs exceptions thrown by reportPluginError without unhandledRejection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0588', async () => {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    const bus = createEventBus({
      reportPluginError() {
        throw new Error('reporter exploded');
      },
    });
    bus.on('com.example.eb', 'ping', () => Promise.reject(new Error('handler rejected')));
    bus.emit('com.example.src', 'ping', { x: 1 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(unhandled.length, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
}));

test('toast-manager clamps huge durationMs, caps visible toasts at 5, and ignores Object.prototype pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0589', () => {
  const doc = createFakeDomDocument();
  const capturedDelays = [];
  const win = {
    setTimeout(_fn, delay) {
      capturedDelays.push(delay);
      return capturedDelays.length;
    },
    clearTimeout() {},
  };
  const mgr = createToastAndDialogManager(doc, win, {});
  withPatchedObjectProto('title', { value: 'polluted-title' }, () => {
    for (let i = 0; i < 8; i += 1) {
      mgr.showToast('com.example.toast', `msg-${i}`, { durationMs: 1e30 });
    }
  });
  assert.ok(capturedDelays.every((d) => Number.isFinite(d) && d <= 2147483647));
  const toastNodes = doc.body.querySelectorAll('[role="status"]');
  assert.ok(toastNodes.length <= 5, `expected <= 5 visible toasts, got ${toastNodes.length}`);
  mgr.dispose();
}));

test('browser-io ignores Object.prototype.reason pollution and defers revokeObjectURL', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0590', async () => {
  const doc = createFakeDomDocument();
  const revoked = [];
  const fakeUrl = {
    createObjectURL: () => 'blob:https://example.com/1',
    revokeObjectURL: (u) => revoked.push(u),
  };
  const win = { URL: fakeUrl, Blob };
  const io = createBrowserIo(doc, win, {});

  await withPatchedObjectProto('reason', { value: 'POLLUTED_REASON' }, async () => {
    const failRes = await io.exportText({ filename: 'notes.txt', content: 'hello', mimeType: 'text/html' });
    assert.equal(failRes.ok, false);
    assert.notEqual(failRes.reason, 'POLLUTED_REASON');
  });

  const okRes = await io.exportText({ filename: 'notes.txt', content: 'hello', mimeType: 'text/plain' });
  assert.equal(okRes.ok, true);
  assert.equal(revoked.length, 0);
}));

test('host-settings-ui exposes read-only attributionBadge facade and rejects out-of-range bridge port', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0591', async () => {
  const doc = createFakeDomDocument();
  const settingsRoot = doc.createElement('div');
  settingsRoot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 });
  const sidebar = doc.createElement('div');
  sidebar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 });
  const navList = doc.createElement('div');
  navList.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 });
  for (const label of ['General', 'Application', 'Appearance', 'Browser']) {
    const btn = doc.createElement('button');
    btn.setAttribute('type', 'button');
    btn.textContent = label;
    btn.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36 });
    navList.appendChild(btn);
  }
  sidebar.appendChild(navList);
  const contentPane = doc.createElement('div');
  contentPane.getBoundingClientRect = () => ({ left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 });
  const nativeHeading = doc.createElement('h2');
  nativeHeading.textContent = 'General';
  contentPane.appendChild(nativeHeading);
  settingsRoot.appendChild(sidebar);
  settingsRoot.appendChild(contentPane);
  doc.body.appendChild(settingsRoot);

  doc.querySelectorAll = (sel) => {
    if (typeof sel === 'string' && sel.includes('button')) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.childNodes || []) {
          if (ch.nodeName === 'BUTTON' || ch.getAttribute?.('role') === 'tab' || ch.getAttribute?.('role') === 'menuitem') {
            out.push(ch);
          }
          walk(ch);
        }
      };
      walk(doc.body);
      return out;
    }
    return doc.body.querySelectorAll(sel);
  };

  let configured = null;
  let inlineHost = null;
  const win = {
    setTimeout,
    clearTimeout,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', position: 'static', overflow: 'visible', overflowY: 'visible', flexDirection: 'row', backgroundColor: 'rgb(30, 30, 30)', color: 'rgb(240, 240, 240)' }),
  };
  const ui = createHostSettingsUi(doc, win, {
    settingsPageCoordinator: {
      setInlineHost(h) {
        inlineHost = h;
        return () => { inlineHost = null; };
      },
      onChange() { return () => {}; },
      listPages() { return []; },
    },
    hostBridge: {
      getHostAdminState: async () => ({
        ok: true,
        hostVersion: '6.0.4',
        addons: [],
        remoteBridge: { enabled: true, port: 19384, bindHost: '127.0.0.1', publicUrl: '' },
      }),
      configureRemoteBridge: async (payload) => {
        configured = payload;
        return { ok: true };
      },
    },
  });
  let capturedClosedRoot = null;
  const origCreateEl = doc.createElement;
  doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    const origAttach = el.attachShadow;
    el.attachShadow = (init) => {
      const sr = origAttach.call(el, init);
      if (init && init.mode === 'closed') capturedClosedRoot = sr;
      return sr;
    };
    return el;
  };
  ui.start();
  ui.ensureMount();
  assert.ok(inlineHost && typeof inlineHost.mountInlinePage === 'function');
  const mounted = inlineHost.mountInlinePage({
    pluginMeta: { pluginId: 'com.example.ui', displayName: 'Demo Addon' },
    key: 'demo-settings',
    title: 'Settings',
    kind: 'schema',
    spec: { schema: { type: 'section', children: [] }, state: {} },
  });
  assert.ok(mounted && mounted.attributionBadge);
  assert.equal(mounted.attributionBadge.remove, undefined);
  assert.equal(mounted.attributionBadge.tagName, 'SPAN');
  assert.throws(() => {
    'use strict';
    mounted.attributionBadge.textContent = 'spoofed';
  });
  mounted.close();

  // Invalid bridge port 1938499 must be rejected without calling configureRemoteBridge
  await ui.refresh();
  ui.openPanel();
  await new Promise((r) => setImmediate(r));
  const root = ui.getClosedShadowRoots()[0] || capturedClosedRoot;
  const portInput = root ? root.querySelector('[data-ah-bridge-port="1"]') : null;
  const saveBtn = root ? root.querySelector('[data-ah-bridge-save="1"]') : null;
  assert.ok(portInput, 'expected remote bridge port input');
  assert.ok(saveBtn, 'expected remote bridge save button');
  portInput.value = '1938499';
  portInput.dispatchEvent({ type: 'input', target: portInput });
  saveBtn.click();
  assert.equal(configured, null);
  ui.dispose();
}));

// ============================================================================
// Track F: Remote Web
// ============================================================================

test('addon-collector ignores Object.prototype.strictTrustPolicy pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0592', (t) => {
  const dir = makeTempDir(t, 'extenra-ac-');
  const pluginsRootDir = path.join(dir, 'plugins');
  const addonsDir = path.join(dir, 'addons.d');
  const trustPolicyPath = path.join(dir, 'trust-policy.json');
  fs.mkdirSync(addonsDir, { recursive: true });
  writeFiles(path.join(pluginsRootDir, 'com.example.unapproved'), {
    'src/index.js': "'use strict'; module.exports = function setup() {};\n",
  });
  fs.writeFileSync(
    path.join(addonsDir, 'trusted-addon.json'),
    JSON.stringify(
      baseManifest({
        pluginId: 'com.example.unapproved',
        trustLevel: 'trusted',
        compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      }),
      null,
      2
    )
  );
  fs.writeFileSync(trustPolicyPath, JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');
  const res = withPatchedObjectProto('strictTrustPolicy', { value: false }, () =>
    collectRemoteWebAddons({
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      configJsonPath: null,
    })
  );
  assert.equal(res.addons.length, 0);
  assert.equal(res.rejected.length, 1);
  assert.equal(res.rejected[0].reason, 'ERR_TRUST_POLICY_NOT_APPROVED');
}));

test('dom-guard blocks unsafe URLs on media/link attrs and rejects foreign shadowRoot in clearChildrenSafe', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0593', () => {
  const doc = createFakeDomDocument();
  const badAttrs = {
    poster: 'javascript:alert(1)',
    srcset: 'https://ok.example/a.png 1x, data:text/html,<script>x</script> 2x',
    ping: 'javascript:alert(2)',
    background: 'javascript:alert(3)',
    data: 'data:text/html,boom',
  };
  for (const [k, v] of Object.entries(badAttrs)) {
    assert.throws(
      () => createElementSafe(doc, 'div', { [k]: v }),
      /Forbidden URL scheme|ERR_FORBIDDEN/i,
      `expected ${k} blocked`
    );
  }

  function ShadowRoot() {}
  const foreignShadow = Object.create(ShadowRoot.prototype);
  const prevShadow = globalThis.ShadowRoot;
  const domGuardPath = require.resolve('../../src/adapters/remote-web/dom-guard');
  const prevCached = require.cache[domGuardPath];
  globalThis.ShadowRoot = ShadowRoot;
  try {
    delete require.cache[domGuardPath];
    const freshDomGuard = require(domGuardPath);
    assert.throws(
      () => freshDomGuard.clearChildrenSafe(foreignShadow),
      (err) => Boolean(err && err.code === 'ERR_UNTRUSTED_SHADOW_ROOT')
    );
    const host = doc.createElement('div');
    const child = doc.createElement('span');
    host.appendChild(child);
    freshDomGuard.clearChildrenSafe(host);
    assert.equal(host.childNodes.length, 0);
  } finally {
    if (prevCached) require.cache[domGuardPath] = prevCached;
    else delete require.cache[domGuardPath];
    if (prevShadow === undefined) delete globalThis.ShadowRoot;
    else globalThis.ShadowRoot = prevShadow;
  }
}));

test('remote-lan-server sets framing protection headers on JS 200, 404, 405, and 410 responses', { timeout: 10000 }, veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0594', async (t) => {
  const dir = makeTempDir(t, 'extenra-lan-');
  const distDir = path.join(dir, 'remote-dist');
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'antigravity-remote-host.lib.js'), '// lib\n');
  fs.writeFileSync(path.join(distDir, 'antigravity-remote-host.user.js'), '// user\n');
  fs.writeFileSync(path.join(distDir, 'antigravity-remote-host.meta.js'), '// meta\n');

  const srv = await startRemoteLanServer({ distDir, host: '127.0.0.1', port: 0, ttlSec: 60 });
  t.after(() => srv.close('test_done'));

  const u = new URL(srv.installUrl);
  const port = srv.port;
  const basePath = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;

  const jsRes = await httpRequestRaw({
    port,
    path: new URL(srv.hostLibUrl).pathname,
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(jsRes.statusCode, 200);
  assert.equal(jsRes.headers['x-frame-options'], 'DENY');
  assert.equal(jsRes.headers['content-security-policy'], "frame-ancestors 'none'");

  const nfRes = await httpRequestRaw({
    port,
    path: `${basePath}missing.js`,
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(nfRes.statusCode, 404);
  assert.equal(nfRes.headers['x-frame-options'], 'DENY');
  assert.equal(nfRes.headers['content-security-policy'], "frame-ancestors 'none'");

  const naRes = await httpRequestRaw({
    port,
    method: 'POST',
    path: basePath,
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(naRes.statusCode, 405);
  assert.equal(naRes.headers['x-frame-options'], 'DENY');
  assert.equal(naRes.headers['content-security-policy'], "frame-ancestors 'none'");

  // Verify 410 Gone on second userscript fetch with once: true
  const onceSrv = await startRemoteLanServer({ distDir, host: '127.0.0.1', port: 0, ttlSec: 60, once: true });
  t.after(() => onceSrv.close('test_done'));
  const oncePort = onceSrv.port;
  const oncePath = new URL(onceSrv.userscriptUrl).pathname;
  const firstUser = await httpRequestRaw({
    port: oncePort,
    path: oncePath,
    headers: { Host: `127.0.0.1:${oncePort}` },
  });
  assert.equal(firstUser.statusCode, 200);
  const goneRes = await httpRequestRaw({
    port: oncePort,
    path: oncePath,
    headers: { Host: `127.0.0.1:${oncePort}` },
  });
  assert.equal(goneRes.statusCode, 410);
  assert.equal(goneRes.headers['x-frame-options'], 'DENY');
  assert.equal(goneRes.headers['content-security-policy'], "frame-ancestors 'none'");
}));

test('remote-host-transport rejects invalid JSON 200 OK, trailing garbage pairing code, and redirects', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0595', async () => {
  const validPayload = JSON.stringify({
    v: 1,
    url: 'http://127.0.0.1:19384',
    token: 'a'.repeat(48),
  });
  const encoded = Buffer.from(validPayload, 'utf8').toString('base64url');
  assert.equal(parsePairingCode(`ag-bridge-v1:${encoded}`).ok, true);
  assert.equal(parsePairingCode(`ag-bridge-v1:${encoded}!trailing`).ok, false);

  const nonJsonTransport = createRemoteHostTransport({
    fetchFn: async () => ({
      ok: true,
      status: 200,
      type: 'basic',
      redirected: false,
      text: async () => '<html lang="en"><body>not json</body></html>',
    }),
  });
  const cfgRes = await nonJsonTransport.connect({ baseUrl: 'http://127.0.0.1:19384', token: 'a'.repeat(48), allowLoopbackHttp: true });
  assert.equal(cfgRes.ok, false);
  assert.equal(cfgRes.reason, 'ERR_REMOTE_BRIDGE_INVALID_JSON');

  const redirectTransport = createRemoteHostTransport({
    fetchFn: async () => ({
      ok: false,
      status: 302,
      type: 'basic',
      redirected: true,
      text: async () => '',
    }),
  });
  const redirRes = await redirectTransport.connect({ baseUrl: 'http://127.0.0.1:19384', token: 'a'.repeat(48), allowLoopbackHttp: true });
  assert.equal(redirRes.ok, false);
  assert.equal(redirRes.reason, 'ERR_REMOTE_BRIDGE_REDIRECT_BLOCKED');
}));

test('trusted-types-guard cache key separates policies by origin and allowLoopbackHttp', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0596', () => {
  const calls = [];
  const win = {
    location: { origin: 'https://one.example.com' },
    trustedTypes: {
      createPolicy(name, rules) {
        calls.push(name);
        return { name, createScriptURL: rules.createScriptURL };
      },
    },
  };
  createScopedTrustedTypesGuard(win, { policyName: 'extenra-cache-test', allowedOrigin: 'https://one.example.com', allowLoopbackHttp: false });
  createScopedTrustedTypesGuard(win, { policyName: 'extenra-cache-test', allowedOrigin: 'https://two.example.com', allowLoopbackHttp: false });
  createScopedTrustedTypesGuard(win, { policyName: 'extenra-cache-test', allowedOrigin: 'https://one.example.com', allowLoopbackHttp: true });
  createScopedTrustedTypesGuard(win, { policyName: 'extenra-cache-test', allowedOrigin: 'https://one.example.com', allowLoopbackHttp: false });
  assert.equal(calls.length, 3);
}));

test('qr-ascii uses default quietZone of 4 and produces deterministic matrix', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0597', () => {
  const qr = encodeQrMatrix('https://example.com/pair');
  const renderedDefault = renderQrAscii(qr);
  const renderedExplicit = renderQrAscii(qr, { quietZone: 4 });
  assert.equal(renderedDefault, renderedExplicit);
  const expectedTotal = qr.modules.length + 8;
  assert.equal(renderedDefault.split('\n')[0].length, expectedTotal);
}));
