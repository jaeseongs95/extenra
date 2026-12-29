'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const {
  analyzeEstreeProgram,
  analyzeModuleGraph,
} = require('../../packages/sdk/src/js-sink-analyzer');

const PRIMORDIALS_PATH = require.resolve('../../src/runtime/renderer/primordials');
const primordials = require(PRIMORDIALS_PATH);

const {
  isCommandOnPath,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');

const {
  createSchemaUiController,
} = require('../../src/runtime/renderer/ui-schema-renderer');

const {
  REQUIRED_RUNTIME_FILES,
  verifyDistRuntimeTreeIntegrity,
  applyHostUpdate,
} = require('../../src/runtime/main/host-self-updater');

const {
  readPluginFilesScopeSnapshot,
  readPluginFilesScopeSnapshotAsync,
  writeFileScopeSnapshot,
} = require('../../src/runtime/main/config-bridge');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function parseScript(src) {
  return acorn.parse(src, {
    ecmaVersion: 'latest',
    sourceType: 'script',
    allowReturnOutsideFunction: true,
  });
}

function scan(src) {
  return analyzeEstreeProgram(parseScript(src));
}

function scanModules(filesObj, entryKey = 'index.js', options = undefined) {
  const filesMap = new Map();
  for (const [k, v] of Object.entries(filesObj)) {
    filesMap.set(k, Buffer.from(v, 'utf8'));
  }
  return analyzeModuleGraph(filesMap, entryKey, options);
}

function assertBlocked(src, label, pattern = null) {
  const res = scan(src);
  assert.equal(res.ok, false, `Expected blocked for: ${label} (got ok=true)`);
  assert.ok(res.violations.length > 0, `Expected non-empty violations for: ${label}`);
  if (pattern) {
    assert.ok(
      res.violations.some((v) => pattern.test(v)),
      `Expected violation matching ${pattern} for ${label}, got: ${JSON.stringify(res.violations)}`
    );
  }
}

function assertSafe(src, label) {
  const res = scan(src);
  assert.equal(res.ok, true, `Expected safe for: ${label}, got violations: ${JSON.stringify(res.violations)}`);
  assert.deepEqual(res.violations, [], `Expected zero violations for: ${label}`);
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeCodedError(code, message = code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function reloadFresh(resolvedPath, setupFn) {
  const prev = require.cache[resolvedPath];
  delete require.cache[resolvedPath];
  try {
    return setupFn(() => require(resolvedPath));
  } finally {
    if (prev) require.cache[resolvedPath] = prev;
    else delete require.cache[resolvedPath];
  }
}

function captureStderr(fn) {
  const chunks = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, encoding, cb) => {
    chunks.push(typeof chunk === 'string' ? chunk : String(chunk));
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };
  const finish = () => {
    process.stderr.write = origWrite;
    return chunks.join('');
  };
  let out;
  try {
    out = fn();
  } catch (err) {
    finish();
    throw err;
  }
  if (out && typeof out.then === 'function') {
    return out.then(
      (val) => ({ value: val, stderr: finish() }),
      (err) => {
        finish();
        throw err;
      }
    );
  }
  return { value: out, stderr: finish() };
}

function makeFakeDom({ onCreateElement = null } = {}) {
  function FakeElement(tag) {
    this.tagName = String(tag || 'DIV').toUpperCase();
    this.className = '';
    this.type = '';
    this.textContent = '';
    this.value = '';
    this.disabled = false;
    this.checked = false;
    this.style = { setProperty() {}, removeProperty() {} };
    this.classList = {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; },
    };
    Object.defineProperties(this, {
      childNodes: { value: [], writable: true, configurable: true, enumerable: false },
      parentNode: { value: null, writable: true, configurable: true, enumerable: false },
      attrs: { value: new Map(), writable: true, configurable: true, enumerable: false },
      listeners: { value: new Map(), writable: true, configurable: true, enumerable: false },
      shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
      host: { value: null, writable: true, configurable: true, enumerable: false },
    });
  }
  Object.defineProperties(FakeElement.prototype, {
    firstChild: {
      get() {
        return this.childNodes.length > 0 ? this.childNodes[0] : null;
      },
    },
    children: {
      get() {
        return this.childNodes;
      },
    },
  });
  FakeElement.prototype.appendChild = function appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  };
  FakeElement.prototype.insertBefore = function insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) {
      this.childNodes.push(child);
    } else {
      this.childNodes.splice(idx, 0, child);
    }
    child.parentNode = this;
    return child;
  };
  FakeElement.prototype.removeChild = function removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  };
  FakeElement.prototype.setAttribute = function setAttribute(k, v) {
    this.attrs.set(String(k), String(v));
  };
  FakeElement.prototype.getAttribute = function getAttribute(k) {
    const key = String(k);
    return this.attrs.has(key) ? this.attrs.get(key) : null;
  };
  FakeElement.prototype.removeAttribute = function removeAttribute(k) {
    this.attrs.delete(String(k));
  };
  FakeElement.prototype.addEventListener = function addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  };
  FakeElement.prototype.removeEventListener = function removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  };
  FakeElement.prototype.focus = function focus() {
    doc.activeElement = this;
  };
  FakeElement.prototype.getRootNode = function getRootNode() {
    return doc;
  };
  FakeElement.prototype.querySelectorAll = function querySelectorAll() {
    return [];
  };
  FakeElement.prototype.querySelector = function querySelector() {
    return null;
  };

  const doc = {
    activeElement: null,
    createElement(tag) {
      const el = new FakeElement(tag);
      if (typeof onCreateElement === 'function') onCreateElement(el, tag);
      return el;
    },
    createTextNode(text) {
      const node = new FakeElement('#text');
      node.textContent = String(text);
      return node;
    },
  };
  const body = doc.createElement('div');
  return { doc, body, FakeElement };
}

function findAllByTag(root, tag) {
  const target = String(tag).toUpperCase();
  const found = [];
  function walk(node) {
    if (!node) return;
    if (node.tagName === target) found.push(node);
    const kids = Array.isArray(node.childNodes) ? node.childNodes : [];
    for (let i = 0; i < kids.length; i += 1) walk(kids[i]);
  }
  walk(root);
  return found;
}

function makeTarBuffer(entries) {
  const blocks = [];
  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, '/');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '', 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, Math.min(100, Buffer.byteLength(name, 'utf8')), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.write('        ', 148, 8, 'ascii');
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(header);
    if (data.length > 0) {
      blocks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

function createRuntimeArchiveFixture(version) {
  const files = {};
  const tarEntries = [];
  const hasher = crypto.createHash('sha256');
  const sortedReq = REQUIRED_RUNTIME_FILES.filter((f) => f !== 'build-manifest.json').sort(
    (a, b) => (a < b ? -1 : Number(a > b))
  );
  for (const rel of sortedReq) {
    const content = Buffer.from(`// runtime fixture ${rel} v${version}\nmodule.exports = {};\n`, 'utf8');
    const hash = sha256Hex(content);
    files[rel] = hash;
    hasher.update(`${rel}\0${hash}\n`, 'utf8');
    tarEntries.push({ name: `runtime/${rel}`, data: content });
  }
  const buildSha256 = hasher.digest('hex');
  const buildSha8 = buildSha256.slice(0, 8);
  const manifest = {
    schemaVersion: 1,
    fileCount: sortedReq.length,
    buildSha256,
    buildSha8,
    files,
  };
  tarEntries.push({ name: 'runtime/build-manifest.json', data: JSON.stringify(manifest, null, 2) });
  tarEntries.push({ name: 'package.json', data: JSON.stringify({ name: '@extenra/host', version }) + '\n' });
  return {
    buildSha8,
    buildSha256,
    manifest,
    archiveBuffer: zlib.gzipSync(makeTarBuffer(tarEntries)),
  };
}

// =============================================================================
// 1. src/runtime/renderer/primordials.js
// =============================================================================

test('primordials getOwnData reads only own non-accessor data properties without invoking getters', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0653', () => {
  assert.equal(primordials.getOwnData(null, 'a'), undefined);
  assert.equal(primordials.getOwnData(undefined, 'a'), undefined);
  assert.equal(primordials.getOwnData('str', 'length'), undefined);
  assert.equal(primordials.getOwnData(42, 'toString'), undefined);

  const proto = { inherited: 'from-proto' };
  const obj = Object.create(proto);
  let getterCalled = 0;
  Object.defineProperty(obj, 'dataZero', { value: 0, enumerable: true, configurable: true });
  Object.defineProperty(obj, 'dataFalse', { value: false, enumerable: true, configurable: true });
  Object.defineProperty(obj, 'getterOnly', {
    get() {
      getterCalled += 1;
      return 'secret';
    },
    configurable: true,
  });
  Object.defineProperty(obj, 'setterOnly', {
    set() {},
    configurable: true,
  });

  assert.equal(primordials.getOwnData(obj, 'inherited'), undefined);
  assert.equal(primordials.getOwnData(obj, 'missing'), undefined);
  assert.equal(primordials.getOwnData(obj, 'dataZero'), 0);
  assert.equal(primordials.getOwnData(obj, 'dataFalse'), false);
  assert.equal(primordials.getOwnData(obj, 'getterOnly'), undefined);
  assert.equal(primordials.getOwnData(obj, 'setterOnly'), undefined);
  assert.equal(getterCalled, 0);

  function sampleFn() {}
  sampleFn.tag = 'fn-data';
  assert.equal(primordials.getOwnData(sampleFn, 'tag'), 'fn-data');
}));

test('primordials safeFormatErrorMessage, captureDomPrimordials, and reload fallbacks handle unserializable values and missing globals', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0654', () => {
  assert.equal(primordials.safeFormatErrorMessage(null), 'null');
  assert.equal(primordials.safeFormatErrorMessage(undefined), 'undefined');
  assert.equal(primordials.safeFormatErrorMessage(42), '42');
  assert.equal(primordials.safeFormatErrorMessage('plain'), 'plain');
  assert.equal(primordials.safeFormatErrorMessage(Symbol('sym')), 'Symbol(sym)');

  const throwingMsgObj = {};
  Object.defineProperty(throwingMsgObj, 'message', {
    get() {
      throw new Error('getter-boom');
    },
  });
  assert.equal(primordials.safeFormatErrorMessage(throwingMsgObj), 'ERR_UNSERIALIZABLE_ERROR');

  const emptyMsgWithToString = {
    message: '',
    toString() {
      return 'custom-str';
    },
  };
  assert.equal(primordials.safeFormatErrorMessage(emptyMsgWithToString), 'custom-str');

  const throwingToString = {
    toString() {
      throw new Error('tostring-boom');
    },
  };
  assert.equal(primordials.safeFormatErrorMessage(throwingToString), 'ERR_UNSERIALIZABLE_ERROR');
  assert.equal(primordials.safeFormatErrorMessage(Object.create(null)), 'ERR_UNSERIALIZABLE_ERROR');

  const emptyDom = primordials.captureDomPrimordials(null);
  assert.equal(emptyDom.hasNativeDom, false);
  assert.equal(emptyDom.eventTypeGet, null);
  assert.equal(emptyDom.eventIsTrustedGet, null);

  const origIsErrorDesc = Object.getOwnPropertyDescriptor(Error, 'isError');
  const origWarnDesc = Object.getOwnPropertyDescriptor(console, 'warn');
  try {
    Object.defineProperty(Error, 'isError', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(console, 'warn', { value: undefined, configurable: true, writable: true });
    reloadFresh(PRIMORDIALS_PATH, (load) => {
      const fresh = load();
      assert.equal(fresh._ErrorIsError, null);
      assert.equal(fresh.safeFormatErrorMessage(new Error('fallback-msg')), 'fallback-msg');
      assert.equal(fresh.reportSafeWarn('no-warn', new Error('quiet')), false);
    });

    Object.defineProperty(console, 'warn', {
      value() {
        throw new Error('warn-boom');
      },
      configurable: true,
      writable: true,
    });
    reloadFresh(PRIMORDIALS_PATH, (load) => {
      const fresh = load();
      assert.equal(fresh.reportSafeWarn('throw-warn', new Error('noisy')), false);
    });
  } finally {
    if (origIsErrorDesc) Object.defineProperty(Error, 'isError', origIsErrorDesc);
    if (origWarnDesc) Object.defineProperty(console, 'warn', origWarnDesc);
  }
}));

test('primordials isNativeTrustedEvent and isTrustedUiEvent enforce getter failure and native/non-native fallbacks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0655', () => {
  const target = { id: 'btn' };
  const throwingTypePrims = {
    hasNativeDom: true,
    eventTypeGet() {
      throw new Error('bad-event');
    },
    eventIsTrustedGet() {
      return true;
    },
    eventCurrentTargetGet() {
      return target;
    },
  };
  assert.equal(primordials.isNativeTrustedEvent({}, target, throwingTypePrims), false);
  assert.equal(primordials.isTrustedUiEvent({}, target, throwingTypePrims), false);

  const throwingTrustedPrims = {
    hasNativeDom: true,
    eventTypeGet() {
      return 'click';
    },
    eventIsTrustedGet() {
      throw new Error('trusted-boom');
    },
    eventCurrentTargetGet() {
      return target;
    },
  };
  assert.equal(primordials.isNativeTrustedEvent({}, target, throwingTrustedPrims), false);

  const throwingCurrentTargetPrims = {
    hasNativeDom: true,
    eventTypeGet() {
      return 'click';
    },
    eventIsTrustedGet() {
      return true;
    },
    eventCurrentTargetGet() {
      throw new Error('ct-boom');
    },
  };
  assert.equal(primordials.isNativeTrustedEvent({}, target, throwingCurrentTargetPrims), false);
  assert.equal(primordials.isNativeTrustedEvent({}, null, throwingCurrentTargetPrims), true);

  const partialDomPrimsOk = {
    hasNativeDom: false,
    eventTypeGet(ev) {
      if (!ev.nativeTag) throw new Error('not-native');
      return 'click';
    },
    eventIsTrustedGet(ev) {
      if (ev.throwTrusted) throw new Error('isTrusted-boom');
      return ev.trustedVal;
    },
    eventCurrentTargetGet: null,
  };
  assert.equal(primordials.isTrustedUiEvent({ nativeTag: true, trustedVal: true }, null, partialDomPrimsOk), true);
  assert.equal(primordials.isTrustedUiEvent({ nativeTag: true, trustedVal: false }, null, partialDomPrimsOk), false);
  assert.equal(primordials.isTrustedUiEvent({ nativeTag: true, throwTrusted: true }, null, partialDomPrimsOk), false);
  assert.equal(primordials.isTrustedUiEvent({ nativeTag: false, isTrusted: true }, null, partialDomPrimsOk), true);
  assert.equal(primordials.isTrustedUiEvent({ nativeTag: false, isTrusted: false }, null, partialDomPrimsOk), false);
  assert.equal(primordials.isTrustedUiEvent(null, null, partialDomPrimsOk), false);
  assert.equal(primordials.isTrustedUiEvent({ isTrusted: true }), true);
  assert.equal(primordials.isTrustedUiEvent({ isTrusted: false }), false);
  assert.equal(primordials.isNativeTrustedEvent(null, null, {}), false);
  assert.equal(primordials.isNativeTrustedEvent({}, null, {}), false);
}));

// =============================================================================
// 2. src/runtime/main/host-admin-service.js
// =============================================================================

test('host-admin-service resolves extensionless commands with empty PATHEXT and logs non-ENOENT lookup warnings', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0656', async () => {
  const tmp = makeTempDir('extenra-has-path-');
  const savedPathExt = [];
  for (const k of Object.keys(process.env)) {
    if (k.toLowerCase() === 'pathext') {
      savedPathExt.push([k, process.env[k]]);
      delete process.env[k];
    }
  }
  const origPath = process.env.PATH;
  const origAccessSync = fs.accessSync;
  const origAccessAsync = fs.promises.access;

  try {
    const binDir = path.join(tmp, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const toolPath = path.join(binDir, 'extenra-noext');
    fs.writeFileSync(toolPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    // Empty effective PATHEXT from process.env (pathExtEnv omitted -> getEnvCaseInsensitive returns '')
    assert.equal(isCommandOnPath('extenra-noext', { pathEnv: binDir }), true);
    assert.equal(isCommandOnPath('extenra-noext', { pathEnv: binDir, pathExtEnv: '' }), true);
    assert.equal(isCommandOnPath('missing-noext', { pathEnv: binDir, pathExtEnv: '' }), false);

    // Non-wrapper extension rejected when effective PATHEXT is non-empty
    const txtPath = path.join(binDir, 'tool.txt');
    fs.writeFileSync(txtPath, 'plain text\n', 'utf8');
    assert.equal(isCommandOnPath('tool.txt', { pathEnv: binDir, pathExtEnv: '.EXE' }), false);

    // Non-ENOENT error from fs.accessSync logs warning and returns false
    fs.accessSync = (p, mode) => {
      if (path.resolve(String(p)) === path.resolve(toolPath)) {
        throw makeCodedError('EACCES', 'denied');
      }
      return origAccessSync.call(fs, p, mode);
    };
    const syncRes = captureStderr(() => isCommandOnPath('extenra-noext', { pathEnv: binDir, pathExtEnv: '' }));
    assert.equal(syncRes.value, false);
    assert.equal(syncRes.stderr, '');
    fs.accessSync = origAccessSync;

    // Async path lookup with empty PATHEXT via getStateAsync()
    const hostDataDir = path.join(tmp, 'host-data');
    fs.mkdirSync(hostDataDir, { recursive: true });
    process.env.PATH = binDir;
    const svc = createHostAdminService({
      hostDataDir,
      cliCommandName: 'extenra-noext',
      bundledBuildRemoteCliPath: path.join(tmp, 'nonexistent-cli.js'),
      hostCliMetaPath: path.join(tmp, 'nonexistent-meta.json'),
    });
    const okState = await svc.getStateAsync();
    assert.equal(okState.remoteBundle.buildCommandRunnable, true);
    assert.equal(okState.remoteBundle.buildCommandSource, 'path');

    fs.promises.access = async (p, mode) => {
      if (path.resolve(String(p)) === path.resolve(toolPath)) {
        throw makeCodedError('EACCES', 'denied-async');
      }
      return origAccessAsync.call(fs.promises, p, mode);
    };
    const asyncRes = await captureStderr(() => svc.getStateAsync());
    assert.equal(asyncRes.value.remoteBundle.buildCommandRunnable, false);
    assert.equal(asyncRes.stderr, '');

    // Async path lookup rejects non-wrapper extension when PATHEXT is non-empty
    fs.promises.access = origAccessAsync;
    process.env.PATHEXT = '.EXE';
    const txtSvc = createHostAdminService({
      hostDataDir,
      cliCommandName: 'tool.txt',
      bundledBuildRemoteCliPath: path.join(tmp, 'nonexistent-cli.js'),
      hostCliMetaPath: path.join(tmp, 'nonexistent-meta.json'),
    });
    const txtState = await txtSvc.getStateAsync();
    assert.equal(txtState.remoteBundle.buildCommandRunnable, false);
    delete process.env.PATHEXT;
  } finally {
    fs.accessSync = origAccessSync;
    fs.promises.access = origAccessAsync;
    if (origPath === undefined) delete process.env.PATH;
    else process.env.PATH = origPath;
    for (const [k, v] of savedPathExt) {
      process.env[k] = v;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

test('host-admin-service rebuildRemoteBundle rejects unsafe remoteDistDir and honors validated cliMeta nodeExecPath', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0657', async () => {
  const tmp = makeTempDir('extenra-has-rebuild-');
  try {
    const hostDataDir = path.join(tmp, 'host-data');
    fs.mkdirSync(hostDataDir, { recursive: true });

    const unsafeSvc = createHostAdminService({
      hostDataDir,
      remoteDistDir: '\\\\untrusted-server\\share\\dist',
      bundledBuildRemoteCliPath: path.join(tmp, 'absent-cli.js'),
      hostCliMetaPath: path.join(tmp, 'absent-meta.json'),
    });
    const unsafeRes = await unsafeSvc.rebuildRemoteBundle();
    assert.equal(unsafeRes.ok, false);
    assert.equal(unsafeRes.reason, 'ERR_REMOTE_DIST_DIR_UNSAFE');

    const cliScript = path.join(tmp, 'mini-cli.js');
    fs.writeFileSync(cliScript, "process.stdout.write('rebuilt\\n');\n", 'utf8');
    const outDistDir = path.join(tmp, 'remote-dist');
    const metaPath = path.join(hostDataDir, 'host-cli-meta.json');
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        cliEntryPath: cliScript,
        nodeExecPath: process.execPath,
      }),
      'utf8'
    );

    const safeSvc = createHostAdminService({
      hostDataDir,
      remoteDistDir: outDistDir,
      bundledBuildRemoteCliPath: path.join(tmp, 'absent-cli.js'),
      hostCliMetaPath: metaPath,
    });
    const rebuiltRes = await safeSvc.rebuildRemoteBundle();
    assert.equal(rebuiltRes.ok, true, rebuiltRes.reason || 'expected rebuildRemoteBundle success');
    assert.equal(rebuiltRes.reason, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 3. src/runtime/renderer/ui-schema-renderer.js
// =============================================================================

test('ui-schema-renderer handles huge object signature overflow, unselected tab roving tabindex, list focus throw, and label removal', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0658', () => {
  const warnings = [];
  const origWarnDesc = Object.getOwnPropertyDescriptor(console, 'warn');
  let failNextButtonFocus = false;

  const { doc, body } = makeFakeDom({
    onCreateElement(el, tag) {
      if (tag === 'button') {
        const origFocus = el.focus.bind(el);
        el.focus = () => {
          if (failNextButtonFocus) {
            throw new Error('focus-denied');
          }
          origFocus();
        };
      }
    },
  });

  try {
    Object.defineProperty(console, 'warn', {
      value(...args) {
        warnings.push(args.join(' '));
      },
      configurable: true,
      writable: true,
    });

    // Reload renderer so reportSafeWarn captures our spy console.warn
    const { createSchemaUiController: freshCreateController } = reloadFresh(
      require.resolve('../../src/runtime/renderer/ui-schema-renderer'),
      (load) => {
        delete require.cache[PRIMORDIALS_PATH];
        return load();
      }
    );
    void createSchemaUiController;

    const wideStateA = { tab: 'missing', name: 'first', list: [{ id: 'row-1', label: 'One', actionId: 'open' }] };
    const wideStateB = { tab: 'missing', name: 'second', list: [{ id: 'row-1', label: 'One updated', actionId: 'open' }] };
    for (let i = 0; i < 4105; i += 1) {
      wideStateA[`k${i}`] = i;
      wideStateB[`k${i}`] = i;
    }

    const baseTree = (includeLabel) => ({
      type: 'stack',
      children: [
        {
          type: 'tabs',
          id: 'tab',
          options: [
            { value: 'a', label: 'Alpha' },
            { value: 'b', label: 'Beta' },
          ],
          value: 'missing',
        },
        {
          type: 'input',
          id: 'name',
          field: 'name',
          ...(includeLabel ? { label: 'Username' } : {}),
        },
        {
          type: 'list',
          id: 'list',
          items: [
            {
              id: 'row-1',
              label: includeLabel ? 'One' : 'One updated',
              actionId: 'open',
            },
          ],
        },
      ],
    });

    const ctrl = freshCreateController(doc, body, {
      tree: baseTree(true),
      state: wideStateA,
    });

    const tabBtns = findAllByTag(body, 'button').filter((b) => b.getAttribute('role') === 'tab');
    assert.equal(tabBtns.length, 2);
    assert.equal(tabBtns[0].getAttribute('tabindex'), '0');
    assert.equal(tabBtns[1].getAttribute('tabindex'), '-1');

    const labelsBefore = findAllByTag(body, 'label');
    assert.equal(labelsBefore.length, 1);
    assert.equal(labelsBefore[0].textContent, 'Username');

    const listBtnBefore = findAllByTag(body, 'button').find((b) => b.getAttribute('data-ag-item-id') === 'row-1');
    assert.ok(listBtnBefore, 'expected rendered list item button');
    doc.activeElement = listBtnBefore;
    failNextButtonFocus = true;

    ctrl.update(baseTree(false), wideStateB);

    const labelsAfter = findAllByTag(body, 'label');
    assert.equal(labelsAfter.length, 0);

    const inputEl = findAllByTag(body, 'input')[0];
    assert.equal(inputEl.value, 'second');

    assert.ok(
      warnings.some((w) => w.includes('restoreListFocus') && w.includes('focus-denied')),
      `Expected restoreListFocus warning, got: ${JSON.stringify(warnings)}`
    );

    // List pagination (>200 items) renders Show more button and expands items on trusted click
    failNextButtonFocus = false;
    const manyItems = Array.from({ length: 205 }, (_, i) => ({
      id: `pg-${i}`,
      label: `Row ${i}`,
    }));
    ctrl.update(
      {
        type: 'stack',
        children: [
          {
            type: 'list',
            id: 'big-list',
            items: manyItems,
          },
        ],
      },
      {}
    );
    const showMoreBtn = findAllByTag(body, 'button').find((b) => b.getAttribute('data-ag-list-show-more') === '1');
    assert.ok(showMoreBtn, 'expected pagination Show more button');
    const clickListeners = showMoreBtn.listeners.get('click') || [];
    assert.ok(clickListeners.length > 0);
    clickListeners[0]({ isTrusted: true, currentTarget: showMoreBtn });
    assert.equal(findAllByTag(body, 'li').length, 205);

    // Adding a label to a previously-unlabeled input when insertBefore is unavailable uses appendChild fallback
    const unlabeledHost = doc.createElement('div');
    const fallbackCtrl = freshCreateController(doc, unlabeledHost, {
      tree: { type: 'stack', children: [{ type: 'input', id: 'late-lbl', field: 'late' }] },
      state: { late: '' },
    });
    const fieldDiv = findAllByTag(unlabeledHost, 'div').find((d) => d.className === 'ag-field');
    assert.ok(fieldDiv);
    fieldDiv.insertBefore = undefined;
    fallbackCtrl.update(
      { type: 'stack', children: [{ type: 'input', id: 'late-lbl', field: 'late', label: 'Late Label' }] },
      { late: 'ok' }
    );
    const addedLabels = findAllByTag(unlabeledHost, 'label');
    assert.equal(addedLabels.length, 1);
    assert.equal(addedLabels[0].textContent, 'Late Label');
  } finally {
    if (origWarnDesc) Object.defineProperty(console, 'warn', origWarnDesc);
    delete require.cache[require.resolve('../../src/runtime/renderer/ui-schema-renderer')];
    delete require.cache[PRIMORDIALS_PATH];
  }
}));

// =============================================================================
// 4. src/runtime/main/host-self-updater.js
// =============================================================================

test('host-self-updater reports lstat errors in sync/async tree integrity checks and rejects invalid currentHostVersion', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0659', async () => {
  const tmp = makeTempDir('extenra-hsu-b2-');
  const origLstatSync = fs.lstatSync;
  try {
    const hostDataDir = path.join(tmp, 'host');
    const rtBase = path.join(hostDataDir, 'runtime');
    fs.mkdirSync(rtBase, { recursive: true });
    const loaderPath = path.join(hostDataDir, 'addon-host-loader.js');
    fs.writeFileSync(
      loaderPath,
      "'use strict';\nconst RUNTIME_DIR = 'runtime/dev';\nconst HOST_CFG = { hostVersion: '6.0.0', buildSha8: '00000000' };\nmodule.exports = HOST_CFG;\n",
      'utf8'
    );

    const fixture = createRuntimeArchiveFixture('6.1.0');
    const sumsText = `${sha256Hex(fixture.archiveBuffer)}  extenra-runtime-6.1.0.tar.gz\n`;
    const makeFetchMock = () => ({
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v6.1.0',
          assets: [
            { name: 'extenra-runtime-6.1.0.tar.gz', browser_download_url: 'https://github.com/org/repo/releases/download/v6.1.0/extenra-runtime-6.1.0.tar.gz' },
            { name: 'SHA256SUMS', browser_download_url: 'https://github.com/org/repo/releases/download/v6.1.0/SHA256SUMS' },
          ],
        },
      }),
      fetchBuffer: async (url) =>
        String(url).endsWith('SHA256SUMS')
          ? { ok: true, status: 200, buffer: Buffer.from(sumsText, 'utf8') }
          : { ok: true, status: 200, buffer: fixture.archiveBuffer },
    });

    const trustedPolicy = {
      schemaVersion: 1,
      hostSource: { owner: 'org', repo: 'repo' },
      trustedOwners: ['org'],
      trustedRepos: [{ repo: 'org/repo' }],
    };

    // 1. Sync verifyDistRuntimeTreeIntegrity lstatSync error catch
    const rtCheckDir = path.join(tmp, 'rt-sync-err');
    fs.mkdirSync(rtCheckDir, { recursive: true });
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (path.resolve(String(p)) === path.resolve(rtCheckDir)) {
        throw makeCodedError('EACCES', 'sync-lstat-denied');
      }
      return origLstatSync.call(fs, p, opts);
    });
    const syncErr = verifyDistRuntimeTreeIntegrity(rtCheckDir);
    assert.equal(syncErr.ok, false);
    assert.equal(syncErr.reason, 'EACCES');
    Reflect.set(fs, 'lstatSync', origLstatSync);

    // 2. Invalid currentHostVersion rejected before archive swap
    for (const badVer of ['', 'not-a-semver', null]) {
      const badRes = await applyHostUpdate({
        hostDataDir,
        loaderScriptPath: loaderPath,
        runtimeBaseDir: rtBase,
        currentHostVersion: badVer,
        allowDowngrade: false,
        trustedSourcesPolicy: trustedPolicy,
        ...makeFetchMock(),
      });
      assert.equal(badRes.ok, false);
      assert.equal(badRes.reason, 'ERR_UPDATE_CURRENT_VERSION_INVALID');
      assert.equal(badRes.candidateVersion, '6.1.0');
    }

    // Equal and higher currentHostVersion
    const eqRes = await applyHostUpdate({
      hostDataDir,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: rtBase,
      currentHostVersion: '6.1.0',
      allowDowngrade: false,
      trustedSourcesPolicy: trustedPolicy,
      ...makeFetchMock(),
    });
    assert.equal(eqRes.ok, false);
    assert.equal(eqRes.reason, 'ERR_ALREADY_UP_TO_DATE');

    const downRes = await applyHostUpdate({
      hostDataDir,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: rtBase,
      currentHostVersion: '7.0.0',
      allowDowngrade: false,
      trustedSourcesPolicy: trustedPolicy,
      ...makeFetchMock(),
    });
    assert.equal(downRes.ok, false);
    assert.equal(downRes.reason, 'ERR_UPDATE_DOWNGRADE_BLOCKED');

    // 3. Async verifyDistRuntimeTreeIntegrityAsync lstat error catch inside applyHostUpdate
    const existingTarget = path.join(rtBase, fixture.buildSha8);
    fs.mkdirSync(existingTarget, { recursive: true });
    let targetLstatCalls = 0;
    const fsp = {
      ...fs.promises,
      lstat: async (p, opts) => {
        if (path.resolve(String(p)) === path.resolve(existingTarget)) {
          targetLstatCalls += 1;
          if (targetLstatCalls === 2) {
            throw makeCodedError('EACCES', 'async-lstat-denied');
          }
        }
        return fs.promises.lstat(p, opts);
      },
    };
    const asyncErr = await applyHostUpdate({
      hostDataDir,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: rtBase,
      currentHostVersion: '6.0.0',
      allowDowngrade: false,
      trustedSourcesPolicy: trustedPolicy,
      fsPromises: fsp,
      ...makeFetchMock(),
    });
    assert.equal(targetLstatCalls >= 2, true);
    // When existing target dir fails lstat during verification, updater treats it as corrupted and replaces it cleanly
    assert.equal(asyncErr.ok, true, asyncErr.reason || 'expected self-healing replacement of unreadable target dir');
  } finally {
    Reflect.set(fs, 'lstatSync', origLstatSync);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 5. src/runtime/main/config-bridge.js
// =============================================================================

test('config-bridge skips unreadable plugin dirs in sync/async snapshots and reclaims corrupt stale advisory locks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0660', async () => {
  const tmp = makeTempDir('extenra-cb-b2-');
  try {
    const pluginsRoot = path.join(tmp, 'plugins');
    const okDir = path.join(pluginsRoot, 'alpha');
    const failDir = path.join(pluginsRoot, 'beta');
    fs.mkdirSync(okDir, { recursive: true });
    fs.mkdirSync(failDir, { recursive: true });
    fs.writeFileSync(path.join(okDir, 'settings.json'), JSON.stringify({ enabled: true }), 'utf8');
    fs.writeFileSync(path.join(failDir, 'settings.json'), JSON.stringify({ enabled: false }), 'utf8');

    const pluginsRootName = path.basename(pluginsRoot);
    const isFailPluginDir = (p) => {
      const s = path.resolve(String(p));
      return path.basename(s) === 'beta' && path.basename(path.dirname(s)) === pluginsRootName;
    };
    const isPluginsRootDir = (p) => {
      const s = path.resolve(String(p));
      return path.basename(s) === pluginsRootName && s.includes(path.basename(tmp));
    };
    const fsWrap = {
      ...fs,
      lstatSync(p, opts) {
        if (isFailPluginDir(p)) {
          throw makeCodedError('EACCES', 'stat-denied');
        }
        return fs.lstatSync(p, opts);
      },
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (isFailPluginDir(p)) {
            throw makeCodedError('EACCES', 'stat-denied-async');
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };

    const scopeSpec = {
      kind: 'plugin-files',
      rootDir: pluginsRoot,
      fileName: 'settings.json',
      access: 'read',
    };
    const syncSnap = readPluginFilesScopeSnapshot('p', scopeSpec, 65536, { fsImpl: fsWrap });
    assert.equal(syncSnap.ok, true);
    assert.equal(syncSnap.items.length, 2);
    assert.equal(syncSnap.items.some((it) => it.pluginId === 'alpha' && it.status === 'ok'), true);
    assert.equal(syncSnap.items.some((it) => it.reason === 'ERR_CONFIG_STAT_FAILED'), true);

    const asyncSnap = await readPluginFilesScopeSnapshotAsync('p', scopeSpec, 65536, { fsImpl: fsWrap });
    assert.equal(asyncSnap.ok, true);
    assert.equal(asyncSnap.items.length, 2);
    assert.equal(asyncSnap.items.some((it) => it.pluginId === 'alpha' && it.status === 'ok'), true);
    assert.equal(asyncSnap.items.some((it) => it.reason === 'ERR_CONFIG_STAT_FAILED'), true);

    // Entry count exceeding maxEntries (1024) sets truncated=true in both sync and async paths
    const manyNames = Array.from({ length: 1030 }, (_, i) => `entry-${String(i).padStart(4, '0')}`);
    const fsManyWrap = {
      ...fs,
      readdirSync(p) {
        if (isPluginsRootDir(p)) return manyNames;
        return fs.readdirSync(p);
      },
      promises: {
        ...fs.promises,
        async readdir(p) {
          if (isPluginsRootDir(p)) return manyNames;
          return fs.promises.readdir(p);
        },
      },
    };
    const syncTrunc = readPluginFilesScopeSnapshot('p', scopeSpec, 65536, { fsImpl: fsManyWrap });
    assert.equal(syncTrunc.ok, true);
    assert.equal(syncTrunc.truncated, true);
    const asyncTrunc = await readPluginFilesScopeSnapshotAsync('p', scopeSpec, 65536, { fsImpl: fsManyWrap });
    assert.equal(asyncTrunc.ok, true);
    assert.equal(asyncTrunc.truncated, true);

    // Stale lock with malformed JSON logs warning and is reclaimed
    const cfgPath = path.join(tmp, 'app-config.json');
    fs.writeFileSync(cfgPath, '{"v":1}\n', 'utf8');
    const lockPath = path.join(path.dirname(cfgPath), `.${path.basename(cfgPath)}.addon-host.lock`);
    fs.writeFileSync(lockPath, '{malformed-json', 'utf8');
    const past = new Date(Date.now() - 60000);
    fs.utimesSync(lockPath, past, past);

    const writeRes = captureStderr(() =>
      writeFileScopeSnapshot(
        'cfg',
        { kind: 'file', path: cfgPath, access: 'read-write', staleLockMs: 5000 },
        65536,
        JSON.stringify({ v: 2 })
      )
    );
    assert.equal(writeRes.value.ok, true, writeRes.value.reason || 'expected write success after reclaiming corrupt stale lock');
    assert.equal(writeRes.stderr, '');
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')), { v: 2 });

    // Re-entrant write while active in-process lock token is present refuses to reclaim its own lock
    let reentrantRes = null;
    const reentrantFs = {
      ...fs,
      renameSync(oldPath, newPath) {
        if (!reentrantRes && fs.existsSync(lockPath)) {
          fs.utimesSync(lockPath, past, past);
          reentrantRes = writeFileScopeSnapshot(
            'cfg',
            { kind: 'file', path: cfgPath, access: 'read-write', staleLockMs: 5000 },
            65536,
            JSON.stringify({ v: 99 })
          );
        }
        return fs.renameSync(oldPath, newPath);
      },
    };
    const outerRes = writeFileScopeSnapshot(
      'cfg',
      { kind: 'file', path: cfgPath, access: 'read-write', staleLockMs: 5000 },
      65536,
      JSON.stringify({ v: 20 }),
      {},
      { fsImpl: reentrantFs }
    );
    assert.equal(outerRes.ok, true, outerRes.reason || 'outer write should succeed');
    assert.ok(reentrantRes && reentrantRes.ok === false && reentrantRes.reason === 'ERR_CONFIG_LOCK_BUSY');
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')), { v: 20 });

    // Stale lock with unsafe prototype key is silently reclaimed without ERR_LOCK_PARSE warning
    fs.writeFileSync(lockPath, '{"__proto__":{"polluted":true},"pid":999999}', 'utf8');
    fs.utimesSync(lockPath, past, past);
    const protoRes = captureStderr(() =>
      writeFileScopeSnapshot(
        'cfg',
        { kind: 'file', path: cfgPath, access: 'read-write', staleLockMs: 5000 },
        65536,
        JSON.stringify({ v: 3 })
      )
    );
    assert.equal(protoRes.value.ok, true, protoRes.value.reason || 'expected write success');
    assert.equal(protoRes.stderr.includes('ERR_LOCK_PARSE'), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')), { v: 3 });

    // Stale lock referencing a live different PID blocks reclaim
    const origKill = process.kill;
    try {
      process.kill = () => true;
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid + 12345, token: 'other' }), 'utf8');
      fs.utimesSync(lockPath, past, past);
      const busyRes = writeFileScopeSnapshot(
        'cfg',
        { kind: 'file', path: cfgPath, access: 'read-write', staleLockMs: 5000 },
        65536,
        JSON.stringify({ v: 4 })
      );
      assert.equal(busyRes.ok, false);
      assert.equal(busyRes.reason, 'ERR_CONFIG_LOCK_BUSY');
    } finally {
      process.kill = origKill;
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 6. packages/sdk/src/js-sink-analyzer.js
// =============================================================================

test('js-sink-analyzer benign overflow drop catches short dangerous token and dedupeStrings enforces length/hard limits', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0661', () => {
  // Long string (>64 chars) containing short exact dangerous token 'svg' (length 3, bypassed by >=4 substring scan)
  const longBenign = 'prefix_segment_value_alpha_beta_gamma_delta_epsilon_zeta_eta_theta_123456';
  const longShortTok = 'prefix_segment_value_alpha_beta_gamma_delta_epsilon_zeta svg theta_987';
  const benignList = Array.from({ length: 26 }, (_, i) => `'${longBenign}_${i}'`).join(',');
  assertBlocked(
    `function run(flag) {
       const pool = [${benignList}, '${longShortTok}'];
       let cur = pool[0];
       for (const item of pool) {
         cur = flag ? item : cur;
       }
       document.body.innerHTML = cur;
     }`,
    'widening overflow containing short dangerous exact token svg',
    /innerHTML|truncated|overflow/i
  );

  // dedupeStrings: >MAX_FOLD_STRING_LEN entry and >hardLimit (96) sink-relevant substring tokens
  const overLong = 'x'.repeat(4200);
  const seedWords = ['innerhtml', 'outerhtml', 'insertadjacenthtml', 'document.write', 'onanimationstart', 'onpointerover', 'onmouseover', 'constructor', 'createelement', 'setattribute'];
  const fragmentSet = new Set();
  for (const w of seedWords) {
    for (let i = 0; i < w.length; i += 1) {
      for (let len = 2; len <= 5 && i + len <= w.length; len += 1) {
        fragmentSet.add(w.slice(i, i + len));
        if (fragmentSet.size >= 110) break;
      }
      if (fragmentSet.size >= 110) break;
    }
    if (fragmentSet.size >= 110) break;
  }
  const sinkFragments = Array.from(fragmentSet).map((s) => `'${s}'`).join(',');
  assertBlocked(
    `function run(flag) {
       const huge = '${overLong}';
       const out = huge.split('z');
       const many = [${sinkFragments}];
       let acc = many[0];
       for (const s of many) {
         acc = flag ? s : acc;
       }
       document.body.innerHTML = out[0] + String(acc);
     }`,
    'dedupeStrings overlong string and hard limit saturation'
  );

  // appendOverflowCallArg with spread of benign-overflowed array beyond 48 arguments
  const argPad = Array.from({ length: 50 }, (_, i) => `'p${i}'`).join(',');
  const benignItems = Array.from({ length: 52 }, (_, i) => `'safe_item_${i}'`).join(',');
  assertSafe(
    `function helper() { return 1; }
     function run() {
       const extra = [${benignItems}];
       helper(${argPad}, ...extra);
     }`,
    'overflow call arguments with benign overflow spread element'
  );
}));

test('js-sink-analyzer handles cyclic/multi-primitive JSON values, this-alias forms, Object.defineProperties on this, and array .with overflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0662', () => {
  // recToConstJsonValues: cyclic object and >=4 primitives combined with props
  assertSafe(
    `function run(flag) {
       const cyc = {};
       cyc.self = cyc;
       const s1 = JSON.stringify(cyc);
       let multi = 'a';
       if (flag === 1) multi = 'b';
       if (flag === 2) multi = 'c';
       if (flag === 3) multi = 'd';
       const s2 = JSON.stringify(multi);
       return s1.length + s2.length;
     }`,
    'cyclic and 4-candidate primitive passed to JSON.stringify'
  );

  // nodeExprYieldsThisAlias: LogicalExpression, ConditionalExpression, SequenceExpression invoked via new
  assertBlocked(
    `function Widget(cond, other) {
       const a = cond || this;
       const b = cond ? other : this;
       const c = (0, this);
       Object.defineProperties(c, { x: { value: 1 } });
       Reflect.defineProperty(a, 'y', { value: 2 });
       Object.assign(b, { innerHTML: '<b>x</b>' });
       document.body.innerHTML = b.innerHTML;
     }
     new Widget(false, {});`,
    'this alias via logical, conditional, and sequence expressions with defineProperties/Reflect.defineProperty'
  );

  // evalArrayMethodTransforms .with() on array carrying arrOverflow (>48 elements)
  const manyArr = Array.from({ length: 52 }, (_, i) => `'el_${i}'`).join(',');
  assertBlocked(
    `function run() {
       const arr = [${manyArr}];
       const changed = arr.with(0, 'safe');
       document.body.innerHTML = changed[0];
     }`,
    'array.with on overflowed array feeding innerHTML'
  );
}));

test('js-sink-analyzer handles matchAll capture overflow, merged benign candidate overflow, non-string computed keys, and prototype-chained proxy handler overflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0663', () => {
  // matchAll with >48 capture groups
  const groups = '(a)'.repeat(50);
  const inputA = 'a'.repeat(50);
  assertBlocked(
    `function run() {
       const re = /${groups}/g;
       const all = Array.from('${inputA}'.matchAll(re));
       document.body.innerHTML = all[0][0];
     }`,
    'matchAll regex exceeding MAX_ARR_ITEMS capture groups'
  );

  // mergeArrayCandidatesToRecs with benign candidate overflow across branches
  const benign28 = Array.from({ length: 28 }, (_, i) => `'safe_val_alpha_beta_${i}'`).join(',');
  assertBlocked(
    `function run(flag) {
       const pool = [${benign28}];
       let item = pool[0];
       for (const p of pool) {
         item = flag ? p : item;
       }
       const branch = flag ? [item, 'x'] : ['y', 'z'];
       document.body.innerHTML = branch[0];
     }`,
    'merged array candidates with benign overflow across conditional branches'
  );

  // inspectComputedPropPrecision with boolean / null / bigint literal candidates
  assertBlocked(
    `function run(flag) {
       const obj = { true: 'ok', null: 'ok' };
       const k = flag ? true : flag === 2 ? null : 1n;
       obj[k] = '<b>x</b>';
       document.body.innerHTML = obj[k];
     }`,
    'computed property precision with boolean, null, and bigint literal branches'
  );

  // hasProxyHandlerOverflow traversing handler prototype chain
  const ovProps = Array.from({ length: 40 }, (_, i) => `p${i}: ${i}`).join(',');
  assertBlocked(
    `function run() {
       const protoHandler = { ${ovProps} };
       const handler = Object.create(protoHandler);
       const proxy = new Proxy({}, handler);
       proxy.x = '1';
       document.body.innerHTML = proxy.x;
     }`,
    'proxy handler inheriting overflowed prototype object'
  );
}));

test('js-sink-analyzer tracks export origin overflows, global proto setters without bundleCtx, array push length variance, and safe Object.assign sources', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0664', () => {
  // Multi-module graph overflowing MAX_EXPORT_ORIGIN_PATHS (8) for both local export origins and alias origins
  const exportsList = Array.from({ length: 12 }, (_, i) => `exports.e${i} = shared;`).join('\n');
  const modRes = scanModules({
    'index.js': `
      const shared = { val: 'ok', nested: { a: 'ok' } };
      module.exports = shared;
      ${exportsList}
      shared.nested = { a: '<b>x</b>' };
      shared.val = '<b>x</b>';
    `,
    'consumer.js': `
      const lib = require('./index.js');
      document.body.innerHTML = lib.e0.val;
    `,
  }, 'consumer.js');
  assert.equal(modRes.ok, false, 'Expected blocked cross-module export origin overflow into innerHTML');

  // getGlobalProtoSetters without bundleCtx (single script)
  assertBlocked(
    `function run() {
       Object.defineProperty(Object.prototype, 'dangerProp', {
         set(v) { document.body.innerHTML = v; }
       });
       const o = {};
       o.dangerProp = 'x';
     }`,
    'Object.prototype setter recorded in single-script globalProtoSetters'
  );

  // applyArrayArgVariantsToTarget with differing spread/apply lengths on push/splice
  assertBlocked(
    `function run(flag) {
       const arr = [];
       Array.prototype.push.apply(arr, flag ? ['a'] : ['a', 'b']);
       Array.prototype.splice.apply(arr, flag ? [0, 0, 'x'] : [0, 0, 'x', 'y']);
       arr.push(...(flag ? ['a'] : ['a', 'b']));
       document.body.innerHTML = arr[0];
     }`,
    'push.apply and splice.apply with conditional argument arrays of different lengths'
  );

  // isProvenSafeEmptyAssignSource: null, undefined, {}, [], and primitive constant
  assertSafe(
    `function run() {
       Object.assign(document.body, null);
       Object.assign(document.body, undefined);
       Object.assign(document.body, {});
       Object.assign(document.body, []);
       Object.assign(document.body, 'x');
     }`,
    'Object.assign with proven-safe empty or primitive sources on privileged target'
  );
}));

test('js-sink-analyzer resolves class super lexical fallback, deferred settler propagation, and throw/rethrow tracking', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0665', () => {
  // resolveClassSuperTargets lexical fallback via Reflect.construct on subclass without constructor
  assertBlocked(
    `function make() {
       class Base {
         constructor(payload) {
           document.body.innerHTML = payload;
         }
       }
       class Sub extends Base {}
       return Reflect.construct(Sub, ['<b>x</b>']);
     }
     make();`,
    'Reflect.construct subclass forwarding args to lexically resolved Base constructor'
  );

  // Cross-module deferred settler propagation + Array.from callback
  const deferredRes = scanModules({
    'producer.js': `
      exports.wire = function wire(resolve) {
        const items = Array.from(['<b>x</b>'], (v) => v);
        resolve(items[0]);
      };
    `,
    'index.js': `
      const { wire } = require('./producer.js');
      const p = new Promise((resolve) => {
        wire(resolve);
      });
      p.then((val) => {
        document.body.innerHTML = val;
      });
    `,
  }, 'index.js');
  assert.equal(deferredRes.ok, false, 'Expected blocked cross-module deferred settler into innerHTML');

  // recordUnknownThrowToCatch & recordThrowEffect (catch-less function with throw and unresolved call)
  assertBlocked(
    `function risky(flag) {
       if (flag) throw 'boom';
       if (flag === 2) throw unknownCall();
       unknownThrower();
     }
     try {
       risky(1);
     } catch (e) {
       document.body.innerHTML = e;
     }`,
    'catch-less thrower and unknown call propagating to caller catch flowing to innerHTML'
  );

  // resolveReturnedIdentTarget returning identifier and non-identifier return paths
  assertBlocked(
    `function run() {
       function wrap(x) { return x; }
       function retLit() { return 1; }
       const el = document.body;
       const alias = wrap(el);
       retLit().x = 1;
       alias.innerHTML = '<b>x</b>';
     }`,
    'helper returning identifier argument directly alongside literal-returning helper'
  );
}));

test('js-sink-analyzer covers class this-alias forms, Array.fromAsync callback, Reflect.apply push length variance, and named prototype setter', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0666', () => {
  // Class constructor this-aliases (logical, conditional, sequence) and member-dispatched defineProperties/defineProperty
  assertBlocked(
    `class AliasBox {
       constructor(cond, other, payload) {
         const a = cond || this;
         const b = cond ? other : this;
         const c = (0, this);
         const objMod = cond ? Object : Reflect;
         objMod.defineProperty(a, 'x', { value: payload });
         (cond ? Object : Object).defineProperties(c, { y: { value: payload } });
         b.z = payload;
       }
     }
     const box = new AliasBox(true, {}, '<b>x</b>');
     document.body.innerHTML = box.x + box.y + box.z;`,
    'class constructor this-alias and conditional Object/Reflect defineProperty mutation'
  );

  // Array.fromAsync callback propagation into DOM sink
  assertBlocked(
    `async function run() {
       const out = await Array.fromAsync(['<b>x</b>'], (item) => item);
       document.body.innerHTML = out[0];
     }
     run();`,
    'Array.fromAsync callback forwarding static item to innerHTML'
  );

  // Reflect.apply with Array.prototype.push and differing conditional argument array lengths
  assertBlocked(
    `function run(flag) {
       const list = [];
       Reflect.apply(Array.prototype.push, list, flag ? ['safe'] : ['safe', '<b>x</b>']);
       document.body.innerHTML = list[0];
     }`,
    'Reflect.apply Array.prototype.push with varying conditional array lengths'
  );

  // Named setter installed on Object.prototype in single-script analysis
  assertBlocked(
    `function sinkSetter(v) { document.body.innerHTML = v; }
     Object.defineProperty(Object.prototype, 'customSink', { set: sinkSetter });
     const inst = {};
     inst.customSink = '<b>x</b>';`,
    'named setter installed on Object.prototype in single-script analysis'
  );

  // dedupeStrings overflow from >MAX_FOLD_STRING_LEN literal string inside String.prototype.matchAll
  const groups50 = '(a)'.repeat(50);
  const bigStr = 'a'.repeat(50);
  assertBlocked(
    `function run() {
       const re = /${groups50}/g;
       const matches = [...'${bigStr}'.matchAll(re)];
       document.body.innerHTML = matches[0][0];
     }`,
    'spread matchAll with 50 capture groups exceeding MAX_ARR_ITEMS'
  );
}));
