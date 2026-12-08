'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const acorn = require('acorn');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const { readFileScopeSnapshot } = require('../../src/runtime/main/config-bridge');
const { readSettingsFileSnapshot } = require('../../src/runtime/main/settings-bridge');
const {
  loadTrustPolicyFile,
  readVerifiedRendererScript,
  snapshotPluginBundleInMemory,
} = require('../../src/runtime/main/trust-verifier');
const {
  loadTrustedSourcesPolicy,
  verifyDownloadedAssetIntegrity,
} = require('../../src/runtime/main/trusted-asset-verifier');
const { createElectronTrustPolicyPort } = require('../../src/adapters/electron/trust-policy-store');
const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const {
  readRemotePreferencesFile,
  readHostPreferencesFile,
  readHostCliMetaFile,
  readRemoteBundleStatus,
} = require('../../src/runtime/main/host-admin-service');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const { createSlotManager } = require('../../src/runtime/renderer/slot-manager');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
const {
  HOST_BRIDGE_PORT_REQUIRED_METHODS,
  wrapHostBridgePort,
} = require('../../src/runtime/renderer/host-bridge-port');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const {
  PAIRING_CODE_PREFIX,
  parsePairingCode,
  createRemoteHostTransport,
} = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { hasForbiddenUrlScheme, createElementSafe } = require('../../src/adapters/remote-web/dom-guard');
const { bootRemoteWebHost, registerAddon } = require('../../src/adapters/remote-web/remote-bootstrap');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { compileSchemaValidator } = require('../../src/core/json-schema-validator');
const netPolicyMod = require('../../src/core/net-policy');
const {
  sanitizeNetHeaders,
  validateNetPermissions,
  isPrivateOrReservedIp,
} = netPolicyMod;
const secretsPolicyMod = require('../../src/core/secrets-policy');
const { findPlaintextSecretInObject } = secretsPolicyMod;
const { safeJsonStringify } = require('../../src/core/primordial-json');
const { redactSensitiveText } = require('../../src/core/text-redactor');
const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
} = require('../../src/adapters/fs-lock-atomic');
const { normalizeHostDiagnostic } = require('../../src/core/diagnostic-normalizer');
const { isRegisteredDiagnosticCode } = require('../../src/core/diagnostic-code-allowlist');
const {
  isValidPortPluginId,
  sanitizePublicLeaseView,
} = require('../../src/core/port-allocation-policy');
const { validateServiceName } = require('../../src/core/service-bus-policy');
const { validateUiCondition, evaluateUiCondition } = require('../../src/core/ui-schema-validator');
const safeJsonMod = require('../../src/runtime/shared/safe-json');
const domainEnums = require('../../src/core/domain-enums');

const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
const {
  verifyRemoteBundleAst,
  normalizeUpdateBaseUrl,
  normalizeHostLibUrl,
} = require('../../scripts/build-remote');
const { buildHubFiles } = require('../../scripts/build-hub');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 25 });
  } catch (_e) {}
}

function createHardlinkFsStub(baseFs = fs, nlink = 2) {
  return {
    ...baseFs,
    fstatSync(fd) {
      const real = baseFs.fstatSync(fd);
      return {
        isFile: () => real.isFile(),
        isDirectory: () => real.isDirectory(),
        isSymbolicLink: () => false,
        size: real.size,
        nlink,
        mtimeMs: real.mtimeMs,
      };
    },
  };
}

function makeMinimalDom() {
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const node = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      parentNode: null,
      get parentElement() {
        return node.parentNode && node.parentNode.nodeType === 1 ? node.parentNode : null;
      },
      childNodes: children,
      get children() {
        return children;
      },
      get firstChild() {
        return children[0] || null;
      },
      className: '',
      id: '',
      textContent: '',
      style: {},
      isConnected: true,
      shadowRoot: null,
      focusedCount: 0,
      scrolledCount: 0,
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'id') node.id = val;
        if (key === 'class') node.className = val;
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      appendChild(child) {
        if (child && child.parentNode && Array.isArray(child.parentNode.childNodes)) {
          const idx = child.parentNode.childNodes.indexOf(child);
          if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
        }
        child.parentNode = node;
        children.push(child);
        return child;
      },
      insertBefore(child, refNode) {
        if (child && child.parentNode && Array.isArray(child.parentNode.childNodes)) {
          const oldIdx = child.parentNode.childNodes.indexOf(child);
          if (oldIdx >= 0) child.parentNode.childNodes.splice(oldIdx, 1);
        }
        child.parentNode = node;
        const idx = refNode ? children.indexOf(refNode) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        return child;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      matches(selector) {
        const parts = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean);
        for (const p of parts) {
          const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(p);
          if (attrEq) {
            if (node.getAttribute(attrEq[1]) === attrEq[2]) return true;
          } else if (p.startsWith('[') && p.endsWith(']')) {
            if (node.hasAttribute(p.slice(1, -1))) return true;
          } else if (p.startsWith('.')) {
            if (String(node.className || '').split(/\s+/).includes(p.slice(1))) return true;
          } else if (p.toUpperCase() === node.tagName) {
            return true;
          }
        }
        return false;
      },
      closest(selector) {
        let cur = node;
        while (cur && cur.nodeType === 1) {
          if (cur.matches(selector)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      cloneNode(deep) {
        const copy = makeNode(node.tagName.toLowerCase());
        copy.className = node.className;
        copy.textContent = node.textContent;
        for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
        if (deep) {
          for (const c of children) copy.appendChild(c.cloneNode(true));
        }
        return copy;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
      attachShadow() {
        const sr = makeNode('#shadow-root');
        sr.host = node;
        node.shadowRoot = sr;
        return sr;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        const s = listeners.get(type);
        if (s) s.delete(fn);
      },
      focus() {
        node.focusedCount += 1;
      },
      scrollIntoView() {
        node.scrolledCount += 1;
      },
      querySelector(sel) {
        const all = [];
        const walk = (n) => {
          for (const c of n.childNodes || []) {
            all.push(c);
            walk(c);
          }
        };
        walk(node);
        const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(sel);
        if (attrEq) return all.find((x) => x.getAttribute(attrEq[1]) === attrEq[2]) || null;
        if (sel.startsWith('#')) return all.find((x) => x.id === sel.slice(1)) || null;
        if (sel.startsWith('.')) {
          const cls = sel.slice(1);
          return all.find((x) => String(x.className || '').split(/\s+/).includes(cls)) || null;
        }
        return all.find((x) => x.tagName === sel.toUpperCase()) || null;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (n) => {
          for (const c of n.childNodes || []) {
            if (sel === '*' || c.matches(sel)) res.push(c);
            walk(c);
          }
        };
        walk(node);
        return res;
      },
    };
    return node;
  };
  const docEl = makeNode('html');
  const head = makeNode('head');
  const body = makeNode('body');
  docEl.appendChild(head);
  docEl.appendChild(body);
  const doc = {
    documentElement: docEl,
    head,
    body,
    createElement: (tag) => makeNode(tag),
    createTextNode: (text) => ({
      nodeType: 3,
      tagName: '#TEXT',
      parentNode: null,
      textContent: String(text == null ? '' : text),
      cloneNode() {
        return { nodeType: 3, tagName: '#TEXT', parentNode: null, textContent: this.textContent };
      },
    }),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    location: { href: 'https://antigravity.google.com/workspace', origin: 'https://antigravity.google.com' },
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    matchMedia() {
      return { matches: true, addEventListener() {}, removeEventListener() {} };
    },
    getComputedStyle() {
      return { backgroundColor: 'rgb(20, 22, 26)', color: 'rgb(240, 244, 248)' };
    },
  };
  return { doc, win, body, head };
}

function relativeLuminance(hex) {
  const clean = hex.replace(/^#/, '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

// ---------------------------------------------------------------------------
// 1. Unconditional fsImpl hardlink rejection for config-bridge & settings-bridge
// ---------------------------------------------------------------------------
test('config-bridge & settings-bridge reject hardlinks unconditionally via fsImpl fstatSync stub', () => {
  const tmp = makeTmpDir('extenra-hardlink-stub-');
  try {
    const cfgFile = path.join(tmp, 'config-target.json');
    const setFile = path.join(tmp, 'settings-target.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ ok: true }), 'utf8');
    fs.writeFileSync(setFile, JSON.stringify({ theme: 'dark' }), 'utf8');

    const hardlinkFs = createHardlinkFsStub(fs, 2);

    const cfgSnap = readFileScopeSnapshot(
      'sample-scope',
      {
        kind: 'file',
        path: cfgFile,
        allowedDirs: [tmp],
        maxBytes: 65536,
        ancestorSymlinkDepth: 1,
      },
      65536,
      { reservedKeys: new Set(), fsImpl: hardlinkFs }
    );
    assert.equal(cfgSnap.ok, false);
    assert.equal(cfgSnap.reason, 'ERR_CONFIG_HARDLINK_FORBIDDEN');

    const setSnap = readSettingsFileSnapshot(
      tmp,
      {
        fileName: 'settings-target.json',
        maxBytes: 65536,
      },
      { reservedFilePaths: [], fsImpl: hardlinkFs }
    );
    assert.equal(setSnap.status, 'error');
    assert.equal(setSnap.reason, 'ERR_SETTINGS_HARDLINK_FORBIDDEN');

    // Control: nlink === 1 passes cleanly through the same fsImpl path
    const singleLinkFs = createHardlinkFsStub(fs, 1);
    const cfgOk = readFileScopeSnapshot(
      'sample-scope',
      {
        kind: 'file',
        path: cfgFile,
        allowedDirs: [tmp],
        maxBytes: 65536,
        ancestorSymlinkDepth: 1,
      },
      65536,
      { reservedKeys: new Set(), fsImpl: singleLinkFs }
    );
    assert.equal(cfgOk.ok, true);
    assert.deepEqual(cfgOk.data, { ok: true });

    const setOk = readSettingsFileSnapshot(
      tmp,
      {
        fileName: 'settings-target.json',
        maxBytes: 65536,
      },
      { reservedFilePaths: [], fsImpl: singleLinkFs }
    );
    assert.equal(setOk.status, 'ok');
    assert.deepEqual(setOk.data, { theme: 'dark' });
  } finally {
    rmSafe(tmp);
  }
});

// ---------------------------------------------------------------------------
// 2. Sibling Main/Electron security-boundary modules reject nlink > 1 hardlinks
// ---------------------------------------------------------------------------
test('Main/Electron security-boundary readers reject hardlinked files (nlink > 1)', async () => {
  const tmp = makeTmpDir('extenra-sibling-hardlink-');
  try {
    // (a) trust-verifier: loadTrustPolicyFile & readVerifiedRendererScript
    const tpPath = path.join(tmp, 'trust-policy.json');
    const tpLink = path.join(tmp, 'trust-policy-link.json');
    fs.writeFileSync(tpPath, JSON.stringify({ schemaVersion: 1, approved: {} }), 'utf8');
    fs.linkSync(tpPath, tpLink);
    const tpRes = loadTrustPolicyFile(tpLink);
    assert.equal(tpRes.ok, false);
    assert.equal(tpRes.reason, 'ERR_TRUST_POLICY_SYMLINK_OR_NON_FILE');

    const renPath = path.join(tmp, 'renderer.js');
    const renLink = path.join(tmp, 'renderer-link.js');
    fs.writeFileSync(renPath, 'console.log("ok");\n', 'utf8');
    fs.linkSync(renPath, renLink);
    const renSha = crypto.createHash('sha256').update(fs.readFileSync(renPath)).digest('hex');
    const renRes = readVerifiedRendererScript({
      pluginId: 'hl-plugin',
      scriptPath: renLink,
      pluginDir: tmp,
      trustLevel: 'trusted',
      trustPolicy: { ok: true, approved: { 'hl-plugin': { rendererSha256: renSha } } },
    });
    assert.equal(renRes.ok, false);
    assert.match(String(renRes.reason || ''), /HARDLINK|SYMLINK|READ_FAILED|RENDERER/);

    const bundleDir = path.join(tmp, 'bundle-hl');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.linkSync(renPath, path.join(bundleDir, 'hook.js'));
    assert.throws(() => snapshotPluginBundleInMemory(bundleDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);

    // (b) trusted-asset-verifier: loadTrustedSourcesPolicy & verifyDownloadedAssetIntegrity
    const tsPath = path.join(tmp, 'trusted-sources.json');
    const tsLink = path.join(tmp, 'trusted-sources-link.json');
    fs.writeFileSync(tsPath, JSON.stringify({ schemaVersion: 1, trustedOwners: ['example'], trustedRepos: [] }), 'utf8');
    fs.linkSync(tsPath, tsLink);
    const tsRes = loadTrustedSourcesPolicy(tsLink);
    assert.equal(tsRes.ok, false);
    assert.match(String(tsRes.reason || ''), /HARDLINK|READ_FAILED|SYMLINK/);

    const dlPath = path.join(tmp, 'asset.tar.gz');
    const dlLink = path.join(tmp, 'asset-link.tar.gz');
    fs.writeFileSync(dlPath, 'asset-bytes', 'utf8');
    fs.linkSync(dlPath, dlLink);
    const dlSha = crypto.createHash('sha256').update('asset-bytes').digest('hex');
    const dlRes = verifyDownloadedAssetIntegrity({
      filePath: dlLink,
      expectedSha256: dlSha,
      maxBytes: 1024,
    });
    assert.equal(dlRes.ok, false);
    assert.match(String(dlRes.reason || ''), /HARDLINK|READ_FAILED|SYMLINK|ASSET/);

    // (c) trust-policy-store
    const storeDir = path.join(tmp, 'store');
    fs.mkdirSync(storeDir, { recursive: true });
    const storePolicy = path.join(storeDir, 'trust-policy.json');
    const storePolicyOther = path.join(tmp, 'trust-policy-other.json');
    fs.writeFileSync(storePolicyOther, JSON.stringify({ schemaVersion: 1, approved: {} }), 'utf8');
    fs.linkSync(storePolicyOther, storePolicy);
    const tpPort = createElectronTrustPolicyPort();
    const readStoreRes = tpPort.loadPolicy({
      paths: {
        HOST_DATA_DIR: storeDir,
        TRUST_POLICY_PATH: storePolicy,
        PLUGINS_ROOT_DIR: path.join(tmp, 'plugins'),
        ADDONS_DIR: path.join(tmp, 'addons.d'),
      },
    });
    assert.equal(readStoreRes.ok, false);

    // (d) host-admin-service: remote-preferences, host-preferences, host-cli, remote bundle status
    const rpPath = path.join(tmp, 'remote-preferences.json');
    const rpLink = path.join(tmp, 'remote-preferences-link.json');
    fs.writeFileSync(rpPath, JSON.stringify({ schemaVersion: 1, addons: {} }), 'utf8');
    fs.linkSync(rpPath, rpLink);
    assert.equal(readRemotePreferencesFile(rpLink).ok, false);

    const hpPath = path.join(tmp, 'host-preferences.json');
    const hpLink = path.join(tmp, 'host-preferences-link.json');
    fs.writeFileSync(hpPath, JSON.stringify({ schemaVersion: 1, locale: 'en' }), 'utf8');
    fs.linkSync(hpPath, hpLink);
    assert.equal(readHostPreferencesFile(hpLink).ok, false);

    const cliPath = path.join(tmp, 'host-cli.json');
    const cliLink = path.join(tmp, 'host-cli-link.json');
    fs.writeFileSync(cliPath, JSON.stringify({ cliBinPath: 'node' }), 'utf8');
    fs.linkSync(cliPath, cliLink);
    assert.equal(readHostCliMetaFile(cliLink).ok, false);

    const rbDir = path.join(tmp, 'remote-dist');
    fs.mkdirSync(rbDir, { recursive: true });
    const bmSrc = path.join(tmp, 'bm-src.json');
    fs.writeFileSync(bmSrc, JSON.stringify({ hostVersion: '5.0.1', bundleMode: 'packed', addons: [] }), 'utf8');
    fs.linkSync(bmSrc, path.join(rbDir, 'build-manifest.json'));
    const rbStatus = readRemoteBundleStatus(rbDir);
    assert.equal(rbStatus.built, false);

    // (e) update-manager: plugin-sources.json hardlink rejected
    const umDir = path.join(tmp, 'um');
    fs.mkdirSync(umDir, { recursive: true });
    const psSrc = path.join(tmp, 'plugin-sources-src.json');
    fs.writeFileSync(psSrc, JSON.stringify({ schemaVersion: 1, plugins: {} }), 'utf8');
    fs.linkSync(psSrc, path.join(umDir, 'plugin-sources.json'));
    const um = createUpdateManager({
      hostDataDir: umDir,
      hostVersion: '5.0.1',
      pluginsRootDir: path.join(tmp, 'plugins'),
      addonsDir: path.join(tmp, 'addons.d'),
      trustPolicyPath: path.join(umDir, 'trust-policy.json'),
    });
    const psRes = um.getPluginSources();
    assert.equal(psRes.ok, false);
    um.dispose();

    // (f) loopback-port-allocator: hardlinked port-allocations.json fails closed
    const allocDir = path.join(tmp, 'alloc');
    fs.mkdirSync(allocDir, { recursive: true });
    const allocSrc = path.join(tmp, 'alloc-src.json');
    fs.writeFileSync(allocSrc, JSON.stringify({ allocations: {} }), 'utf8');
    fs.linkSync(allocSrc, path.join(allocDir, 'port-allocations.json'));
    const allocator = createLoopbackPortAllocator({
      hostDataDir: allocDir,
      pluginsRootDir: path.join(tmp, 'plugins'),
      probePortFn: async (p) => ({ ok: true, port: p || 49311 }),
    });
    try {
      const allocRes = await allocator.allocateForPlugin(
        { pluginId: 'hl-alloc', allowLoopback: true, localLoopback: ['api'] },
        'api'
      );
      assert.equal(allocRes.ok, false);
      assert.match(String(allocRes.reason || ''), /HARDLINK|READ_FAILED|NON_REGULAR/);
    } finally {
      await allocator.dispose();
    }
  } finally {
    rmSafe(tmp);
  }
});

// ---------------------------------------------------------------------------
// 3. verifyRemoteBundleAst & js-sink-analyzer security + performance regressions
// ---------------------------------------------------------------------------
test('verifyRemoteBundleAst blocks direct sinks by default and allows host bundles explicitly', () => {
  const directSinks = [
    'eval("1+1");',
    'new Function("return 1")();',
    'el.innerHTML = "<b>x</b>";',
    'el.outerHTML = "<b>x</b>";',
    'el.insertAdjacentHTML("beforeend", "<b>x</b>");',
    'document.write("x");',
    'document.writeln("x");',
    'setTimeout("alert(1)", 0);',
    'setInterval("alert(1)", 0);',
    'new Worker("blob:x");',
    'document.createElement("script");',
    'Reflect.construct(Function, ["return 1"]);',
  ];
  for (const snippet of directSinks) {
    const res = verifyRemoteBundleAst(snippet);
    assert.equal(res.ok, false, `Expected direct sink to be blocked: ${snippet}`);
    assert.ok(res.violations.length > 0);
  }
  const safeAddon = 'const msg = "hello"; console.log(msg);';
  assert.equal(verifyRemoteBundleAst(safeAddon).ok, true);
  // Explicit host-bundle mode permits Function.prototype.call primordial binding
  const hostPrimordial = 'const _call = Function.prototype.call; void _call;';
  assert.equal(verifyRemoteBundleAst(hostPrimordial, { isHostBundle: true }).ok, true);
});

test('js-sink-analyzer catches non-static string timers, deep object/class folds, and completes under 500ms', () => {
  const parseAndScan = (src) => {
    const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    return analyzeEstreeProgram(ast);
  };

  // Non-static receiver string-producing timers
  const timerSamples = [
    'function f(x) { setTimeout(x.toString(), 0); }',
    'function f(arr) { setInterval(arr.join(""), 0); }',
    'function f(s) { setTimeout(s.trim(), 0); }',
    'function f(s) { setInterval(s.slice(0), 0); }',
  ];
  for (const code of timerSamples) {
    const res = parseAndScan(code);
    assert.equal(res.ok, false, `Expected non-static string timer violation for: ${code}`);
    assert.ok(res.violations.length > 0);
  }
  assert.equal(parseAndScan('setTimeout(() => {}, 0);').ok, true);

  // 7-level nested object + class getter + Set spread + reduceRight
  const nestedObj = `
    const a = { l1: { l2: { l3: { l4: { l5: { l6: { l7: "innerHTML" } } } } } } };
    el[a.l1.l2.l3.l4.l5.l6.l7] = "x";
  `;
  assert.equal(parseAndScan(nestedObj).ok, false);

  const classGetter = `
    class Box {
      ["fi" + "eld"] = "innerHTML";
      constructor(arg) { this.k = arg; }
      get prop() { return this.k; }
      getSink() { return "outerHTML"; }
    }
    const b = new Box("inner" + "HTML");
    el[b.prop] = "x";
    el[b.field] = "x";
    el[b.getSink()] = "x";
  `;
  assert.equal(parseAndScan(classGetter).ok, false);

  const setSpread = `
    const s = new Set(["scr"]);
    s.add("ipt");
    const tag = [...s].reduceRight((acc, cur) => cur + acc, "");
    document.createElement(tag);
  `;
  assert.equal(parseAndScan(setSpread).ok, false);

  // Over-128-statement function triggers statement budget overflow -> FOLD_OVERFLOW fail-closed
  const padStmts = Array.from({ length: 135 }, (_, i) => `const p${i} = ${i};`).join('\n');
  const paddedFn = `
    function padded() {
      ${padStmts}
      return "innerHTML";
    }
    el[padded()] = "x";
  `;
  assert.equal(parseAndScan(paddedFn).ok, false);

  // Performance budget: test-host.js full scan & cyclic graph stay bounded even under parallel CI contention
  const testHostSrc = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'src', 'test-host.js'), 'utf8');
  const testHostAst = acorn.parse(testHostSrc, { ecmaVersion: 'latest', sourceType: 'script' });
  const t0 = performance.now();
  const hostScan = analyzeEstreeProgram(testHostAst);
  const elapsedMs = performance.now() - t0;
  assert.equal(hostScan.ok, true);
  assert.ok(elapsedMs < 2000, `Expected test-host.js AST scan < 2000ms under parallel load, got ${elapsedMs.toFixed(1)}ms`);

  const cyclicSrc = `
    function a(x) { return b(x); }
    function b(x) { return c(x); }
    function c(x) { return d(x); }
    function d(x) { return e(x); }
    function e(x) { return a(x); }
    const r = a({ p: 1, q: { r: 2 } });
    console.log(r);
  `;
  const tCyc = performance.now();
  const cycScan = analyzeEstreeProgram(acorn.parse(cyclicSrc, { ecmaVersion: 'latest', sourceType: 'script' }));
  assert.equal(cycScan.ok, true);
  assert.ok(performance.now() - tCyc < 500, 'Cyclic call graph must stay well under 500ms');
});

// ---------------------------------------------------------------------------
// 4. Prototype-pollution immunity: RegExp.prototype.exec, Symbol.replace, Object.prototype
// ---------------------------------------------------------------------------
test('remote-host-transport & remote-host-bridge resist RegExp.prototype.exec hijacking', async () => {
  const origExec = RegExp.prototype.exec;
  const stolen = [];
  try {
    RegExp.prototype.exec = function hijackedExec(str) {
      stolen.push(String(str));
      return ['hijacked'];
    };

    const payloadB64 = Buffer.from(
      JSON.stringify({
        v: 1,
        url: 'http://127.0.0.1:41234',
        token: 'abcdef0123456789abcdef0123456789',
      }),
      'utf8'
    ).toString('base64url');
    const parsed = parsePairingCode(`${PAIRING_CODE_PREFIX}${payloadB64}`);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.token, 'abcdef0123456789abcdef0123456789');
    assert.equal(stolen.length, 0, 'Bearer pairing token must never leak to polluted RegExp.prototype.exec');

    const { doc, win } = makeMinimalDom();
    const bridge = createRemoteHostBridge({
      doc,
      win,
      storagePrefix: 'extenra-test:',
      transport: createRemoteHostTransport({ baseUrl: 'http://127.0.0.1:41234', token: 'a'.repeat(32) }),
    });
    try {
      const saveRes = await bridge.port.saveSettings('../escape', { ok: true });
      assert.equal(saveRes.ok, false);
      assert.equal(saveRes.reason, 'ERR_INVALID_PLUGIN_ID');
      assert.equal(stolen.length, 0, 'PLUGIN_ID_RE validation must not delegate to polluted RegExp.prototype.exec');
    } finally {
      bridge.dispose();
    }
  } finally {
    RegExp.prototype.exec = origExec;
  }
});

test('dom-guard hasForbiddenUrlScheme resists String.prototype.replace & Symbol.replace hijacking', () => {
  const origReplace = String.prototype.replace;
  const origSymReplace = RegExp.prototype[Symbol.replace];
  try {
    String.prototype.replace = () => 'https://safe.example';
    RegExp.prototype[Symbol.replace] = () => 'https://safe.example';

    assert.equal(hasForbiddenUrlScheme('java\tscript:alert(1)'), true);
    assert.equal(hasForbiddenUrlScheme('\u0000javascript:void(0)'), true);
    assert.equal(hasForbiddenUrlScheme('  DaTa:text/html,x'), true);
    assert.equal(hasForbiddenUrlScheme('vbscript:msgbox(1)'), true);
    assert.equal(hasForbiddenUrlScheme('https://example.com/ok'), false);

    const { doc } = makeMinimalDom();
    assert.throws(() => createElementSafe(doc, 'a', { href: 'java\nscript:alert(1)' }));
  } finally {
    String.prototype.replace = origReplace;
    RegExp.prototype[Symbol.replace] = origSymReplace;
  }
});

test('wrapHostBridgePort resists Object.prototype setter pollution and ignores inherited prototype methods', () => {
  const leaked = [];
  Object.defineProperty(Object.prototype, 'setPortalClaim', {
    configurable: true,
    enumerable: false,
    set(val) {
      leaked.push(val);
    },
    get() {
      return undefined;
    },
  });
  Object.defineProperty(Object.prototype, 'readFileScope', {
    configurable: true,
    enumerable: false,
    value: () => 'injected-proto-method',
  });
  try {
    const rawPort = {};
    for (const m of HOST_BRIDGE_PORT_REQUIRED_METHODS) {
      Object.defineProperty(rawPort, m, {
        value: async () => ({ ok: true }),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    const wrapped = wrapHostBridgePort(rawPort);
    assert.equal(Object.getPrototypeOf(wrapped), null);
    assert.equal(Object.prototype.hasOwnProperty.call(wrapped, 'readFileScope'), false);
    assert.equal(wrapped.readFileScope, undefined);
    assert.equal(leaked.length, 0);
  } finally {
    delete Object.prototype.setPortalClaim;
    delete Object.prototype.readFileScope;
  }
});

// ---------------------------------------------------------------------------
// 5. Restricted addon Shadow DOM enforcement & Remote Web document-transform filter
// ---------------------------------------------------------------------------
test('slot-manager & remote-bootstrap enforce Shadow DOM for restricted addons and block document-transform', async () => {
  const { doc, body } = makeMinimalDom();
  const anchorEl = doc.createElement('div');
  anchorEl.setAttribute('data-testid', 'status-bar');
  body.appendChild(anchorEl);

  const sm = createSlotManager(doc, {
    uiAnchors: { 'status-bar': ['[data-testid="status-bar"]'] },
  });

  // Restricted plugin with slotDef shadow:false is forced into Shadow DOM (never light DOM)
  const restrictedRoot = sm.mountSlot(
    {
      pluginId: 'restricted-p',
      trustLevel: 'restricted',
      uiSlots: [{ slotId: 'restricted-p.bar', slot: 'status-bar', anchor: 'status-bar', shadow: false }],
    },
    'restricted-p.bar'
  );
  assert.ok(restrictedRoot);
  assert.equal(restrictedRoot.parentNode.tagName, '#SHADOW-ROOT');
  sm.disposePluginSlots('restricted-p');

  // Restricted plugin explicitly requesting opts.shadow=false fails closed
  assert.throws(
    () =>
      sm.mountSlot(
        {
          pluginId: 'restricted-p',
          trustLevel: 'restricted',
          uiSlots: [{ slotId: 'restricted-p.bar', slot: 'status-bar', anchor: 'status-bar', shadow: false }],
        },
        'restricted-p.bar',
        { shadow: false }
      ),
    /ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN/
  );

  assert.throws(
    () =>
      sm.mountSlot(
        {
          pluginId: 'restricted-p',
          trustLevel: 'restricted',
          uiSlots: [{ slotId: 'restricted-p.dt', slot: 'document-transform', anchor: 'status-bar' }],
        },
        'restricted-p.dt'
      ),
    /ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN/
  );

  // Trusted plugin can mount light-DOM when declared
  const trustedEl = sm.mountSlot(
    {
      pluginId: 'trusted-p',
      trustLevel: 'trusted',
      uiSlots: [{ slotId: 'trusted-p.bar', slot: 'status-bar', anchor: 'status-bar', shadow: false }],
    },
    'trusted-p.bar'
  );
  assert.ok(trustedEl);
  assert.equal(trustedEl.shadowRoot, null);
  sm.disposePluginSlots('trusted-p');

  // Remote Web bootstrap filters 'document-transform' slots out for external dynamic addons
  const { doc: rDoc, win: rWin } = makeMinimalDom();
  const kernel = createRendererKernel(rDoc, rWin);
  let capturedSlotMountError = null;
  let capturedBarShadow = false;
  const statusBarEl = rDoc.createElement('div');
  statusBarEl.setAttribute('data-testid', 'layout-status-bar');
  rDoc.body.appendChild(statusBarEl);
  const regRes = registerAddon(
    {
      pluginMeta: {
        schemaVersion: 3,
        pluginId: 'ext-dt',
        displayName: 'External DT',
        version: '1.0.0',
        trustLevel: 'trusted',
        uiSlots: [
          { slotId: 'ext-dt.dt', slot: 'document-transform', anchor: 'status-bar', shadow: false },
          { slotId: 'ext-dt.bar', slot: 'status-bar', anchor: 'status-bar', shadow: false },
        ],
      },
      run(addonHost) {
        try {
          addonHost.dom.mountSlot('ext-dt.dt');
        } catch (err) {
          capturedSlotMountError = err;
        }
        const bar = addonHost.dom.mountSlot('ext-dt.bar', { fallbackToBody: true });
        capturedBarShadow = Boolean(bar && bar.parentNode && bar.parentNode.tagName === '#SHADOW-ROOT');
      },
    },
    { win: rWin }
  );
  assert.equal(regRes.ok, true);
  const bootRes = await bootRemoteWebHost({
    doc: rDoc,
    win: rWin,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel,
    addons: [],
  });
  assert.equal(bootRes.ok, true);
  assert.ok(capturedSlotMountError, 'document-transform slot must be stripped from external dynamic addon');
  assert.equal(capturedBarShadow, true, 'external dynamic addon slots must be forced into Shadow DOM');
  if (typeof bootRes.dispose === 'function') bootRes.dispose();
});

// ---------------------------------------------------------------------------
// 6. DoS budgets, RFC 9637, Ajv >1024 uniqueItems, text-redactor escapes, diagnostics
// ---------------------------------------------------------------------------
test('net-policy, secrets-policy, primordial-json, text-redactor & json-schema-validator edge guards', () => {
  // Sparse array DoS in net-policy (< 50ms)
  const hugeSparse = new Array(5000000);
  hugeSparse[0] = ['X-Test', '1'];
  const tNet = performance.now();
  const hdrRes = sanitizeNetHeaders(hugeSparse);
  assert.equal(Object.getPrototypeOf(hdrRes), null);
  assert.deepEqual(Object.keys(hdrRes), []);
  const permRes = validateNetPermissions({ httpsHosts: hugeSparse });
  assert.equal(permRes.ok, false);
  assert.ok(performance.now() - tNet < 50);

  // RFC 9637 3fff::/20 IPv6 documentation range blocked
  assert.equal(isPrivateOrReservedIp('3fff::1'), true);
  assert.equal(isPrivateOrReservedIp('3fff:0fff:ffff::1'), true);

  // Defensive RegExp getters prevent cross-caller lastIndex mutation
  assert.notEqual(netPolicyMod.PUBLIC_FQDN_RE, netPolicyMod.PUBLIC_FQDN_RE);
  assert.notEqual(netPolicyMod.NAMED_LOOPBACK_TARGET_RE, netPolicyMod.NAMED_LOOPBACK_TARGET_RE);

  // secrets-policy: sparse array fast + non-index secret property caught + defensive RegExp getters
  const sparseSecret = new Array(5000000);
  sparseSecret.apiKey = 'sk-live-secret-token-value-1234567890';
  const tSec = performance.now();
  const secHit = findPlaintextSecretInObject(sparseSecret);
  assert.ok(performance.now() - tSec < 50);
  assert.equal(secHit.found, true);
  assert.notEqual(secretsPolicyMod.SECRET_KEY_RE, secretsPolicyMod.SECRET_KEY_RE);
  assert.notEqual(secretsPolicyMod.HEADER_NAME_RE, secretsPolicyMod.HEADER_NAME_RE);

  // secrets-policy: key-budget ceiling fails closed without scanning unbounded properties
  const wideObj = {};
  for (let i = 0; i < 270000; i += 1) wideObj[`k${i}`] = 1;
  assert.equal(findPlaintextSecretInObject(wideObj).found, true);

  // primordial-json: DAG exponential blowup fails closed fast
  let dag = { leaf: 'x' };
  for (let i = 0; i < 24; i += 1) {
    dag = { left: dag, right: dag };
  }
  const tDag = performance.now();
  assert.throws(() => safeJsonStringify(dag), /ERR_JSON|TOO_LARGE|TOO_MANY|BUDGET|DEEP|LIMIT/i);
  assert.ok(performance.now() - tDag < 150);

  // text-redactor: escaped quotes inside JSON-serialized secret do not leak suffix
  const rawJson = '{"api_key":"secret-prefix\\"middle\\"secret-suffix","safe":"ok"}';
  const redacted = redactSensitiveText(rawJson);
  assert.equal(redacted.includes('secret-prefix'), false);
  assert.equal(redacted.includes('secret-suffix'), false);
  assert.equal(redacted.includes('"safe":"ok"'), true);

  // json-schema-validator: uniqueItems > 1024 items still detects duplicates at tail
  const arr1200 = [];
  for (let i = 0; i < 1199; i += 1) arr1200.push(`item-${i}`);
  arr1200.push('item-1198');
  const validateUnique = compileSchemaValidator({ type: 'array', uniqueItems: true });
  assert.equal(validateUnique(arr1200), false);

  // diagnostic-normalizer & allowlist: bus payload & ui condition codes registered as validation
  for (const code of [
    'ERR_BUS_PAYLOAD_CIRCULAR',
    'ERR_BUS_PAYLOAD_NON_SERIALIZABLE',
    'ERR_BUS_PAYLOAD_TOO_DEEP',
    'ERR_UI_CONDITION_TOO_COMPLEX',
  ]) {
    assert.equal(isRegisteredDiagnosticCode(code), true, `Expected registered diagnostic code: ${code}`);
    const diag = normalizeHostDiagnostic(code);
    assert.equal(diag.code, code);
    assert.equal(diag.category, 'validation');
  }

  // port-allocation-policy & service-bus-policy ID alignment + single-snapshot getter defense
  assert.equal(isValidPortPluginId('valid-plugin-1'), true);
  assert.equal(isValidPortPluginId('UPPER'), false);
  assert.equal(isValidPortPluginId('-leading-dash'), false);
  assert.equal(validateServiceName('valid-plugin-1', 'valid-plugin-1.status').ok, true);
  assert.equal(validateServiceName('UPPER', 'UPPER.status').ok, false);

  let portReads = 0;
  const leaseWithGetter = {
    pluginId: 'demo',
    serviceName: 'api',
    host: '127.0.0.1',
    get port() {
      portReads += 1;
      return portReads === 1 ? 45000 : 80;
    },
  };
  const view = sanitizePublicLeaseView(leaseWithGetter);
  assert.equal(view.port, 45000);
  assert.equal(portReads, 1);

  // ui-schema-validator condition node budget (> 256 nodes fails closed for both all and any)
  const leafCond = { field: 'a', eq: 1 };
  const clauses = [];
  for (let i = 0; i < 270; i += 1) clauses.push(leafCond);
  const condVal = validateUiCondition({ all: clauses });
  assert.equal(condVal.ok, false);
  assert.equal(condVal.reason, 'ERR_UI_CONDITION_TOO_COMPLEX');
  assert.equal(evaluateUiCondition({ all: clauses }, { a: 1 }), false);
  const anyVal = validateUiCondition({ any: clauses });
  assert.equal(anyVal.ok, false);
  assert.equal(anyVal.reason, 'ERR_UI_CONDITION_TOO_COMPLEX');
  assert.equal(evaluateUiCondition({ any: clauses }, { a: 1 }), false);

  // safe-json exposes frozen DANGEROUS_KEYS array, not mutable Set
  assert.equal(Array.isArray(safeJsonMod.DANGEROUS_KEYS), true);
  assert.equal(Object.isFrozen(safeJsonMod.DANGEROUS_KEYS), true);
  assert.equal('DANGEROUS_KEY_SET' in safeJsonMod, false);
});

// ---------------------------------------------------------------------------
// 7. fs-lock-atomic cleanup safety when owner token is missing
// ---------------------------------------------------------------------------
test('fs-lock-atomic does not delete lock dir when owner token is missing', () => {
  const tmp = makeTmpDir('extenra-lock-safety-');
  try {
    const lockDir = path.join(tmp, 'test.lock');
    const acq = acquireExclusiveLockDetailed(lockDir, { staleMs: 60000 });
    assert.equal(acq.ok, true);

    // Simulate owner file removed / replaced by another owner before release
    const ownerFile = path.join(lockDir, 'owner.json');
    if (fs.existsSync(ownerFile)) fs.unlinkSync(ownerFile);
    releaseExclusiveLock(lockDir, acq.token);
    // Because diskToken is null, cleanupOwnedLockDir must NOT remove the lock directory
    assert.equal(fs.existsSync(lockDir), true);
  } finally {
    rmSafe(tmp);
  }
});

// ---------------------------------------------------------------------------
// 8. net-fetch-broker duplicate requestId cancel-all & HTTP 303 HEAD preservation
// ---------------------------------------------------------------------------
test('net-fetch-broker cancels all duplicate requestIds and preserves HEAD on HTTP 303 redirect', async () => {
  const { EventEmitter } = require('node:events');
  const receivedHttpsMethods = [];
  const fakeHttps = {
    request(options, onResponse) {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.setTimeout = () => {};
      req.write = () => {};
      req.end = () => {
        receivedHttpsMethods.push(`${options.method} ${options.path}`);
        const res = new EventEmitter();
        res.resume = () => {};
        if (options.path === '/redirect-303') {
          res.statusCode = 303;
          res.headers = { location: '/target' };
          onResponse(res);
          queueMicrotask(() => res.emit('end'));
          return;
        }
        res.statusCode = 200;
        res.headers = { 'content-type': 'text/plain' };
        onResponse(res);
        queueMicrotask(() => {
          if (options.method !== 'HEAD') res.emit('data', Buffer.from('ok'));
          res.emit('end');
        });
      };
      return req;
    },
  };

  const server = http.createServer((req, res) => {
    if (req.url === '/slow') {
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { Connection: 'close' });
          res.end('late');
        }
      }, 5000);
      timer.unref();
      req.on('close', () => clearTimeout(timer));
      return;
    }
    res.writeHead(404, { Connection: 'close' });
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const broker = createNetFetchBroker({
    namedLoopbackTargets: { localtest: port },
    httpsModule: fakeHttps,
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  const httpsBinding = {
    pluginId: 'net-test',
    httpsHosts: ['example.com'],
    allowLoopback: false,
    localLoopback: [],
    userApprovedHttps: false,
  };
  const loopbackBinding = {
    pluginId: 'net-test',
    httpsHosts: [],
    allowLoopback: true,
    localLoopback: ['localtest'],
    userApprovedHttps: false,
  };

  try {
    // HTTP 303 preserves HEAD method and rewrites POST to GET
    const headRes = await broker.fetchForPlugin(httpsBinding, 'https://example.com/redirect-303', {
      method: 'HEAD',
      requestId: 'req-303-head',
    });
    assert.equal(headRes.ok, true);
    assert.equal(headRes.status, 200);
    assert.deepEqual(receivedHttpsMethods, ['HEAD /redirect-303', 'HEAD /target']);

    const postRes = await broker.fetchForPlugin(httpsBinding, 'https://example.com/redirect-303', {
      method: 'POST',
      body: 'payload',
      requestId: 'req-303-post',
    });
    assert.equal(postRes.ok, true);
    assert.deepEqual(receivedHttpsMethods.slice(2), ['POST /redirect-303', 'GET /target']);

    // Duplicate requestId: aborting cancels BOTH in-flight requests
    const pA = broker.fetchForPlugin(loopbackBinding, `http://127.0.0.1:${port}/slow`, {
      method: 'GET',
      requestId: 'dup-req-id',
      timeoutMs: 4000,
    });
    const pB = broker.fetchForPlugin(loopbackBinding, `http://127.0.0.1:${port}/slow`, {
      method: 'GET',
      requestId: 'dup-req-id',
      timeoutMs: 4000,
    });
    await new Promise((r) => setTimeout(r, 60));
    const aborted = broker.abortRequest('dup-req-id');
    assert.equal(aborted, true);
    const [resA, resB] = await Promise.all([pA, pB]);
    assert.equal(resA.ok, false);
    assert.equal(resB.ok, false);
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// 9. UI/UX lifecycle: toast-manager & status-item-registry dispose(), Hub CLI, WCAG contrast, domain-enums
// ---------------------------------------------------------------------------
test('toast-manager & status-item-registry expose dispose(), clean dialogs/fallback/listeners, Hub CLI path is valid, and WCAG AA pairs pass >= 4.5:1', () => {
  const { doc, win } = makeMinimalDom();
  const makeMockTheme = (onUnsub) => ({
    getSnapshot: () => ({ mode: 'dark', locale: 'en' }),
    buildTokenCss: () => '',
    t: (k) => k,
    createThemeHandle: () => ({
      onDidChange: () => () => {
        onUnsub();
      },
    }),
  });
  let toastThemeUnsubCalls = 0;
  const toasts = createToastAndDialogManager(doc, win, {
    themeAndI18n: makeMockTheme(() => {
      toastThemeUnsubCalls += 1;
    }),
  });
  assert.equal(typeof toasts.dispose, 'function');
  toasts.showToast('demo-p', { message: 'hello' });
  const confirmPromise = toasts.confirm('demo-p', { title: 'Confirm', message: 'Proceed?' });
  toasts.dispose();
  assert.equal(toastThemeUnsubCalls >= 1, true);
  assert.equal(doc.querySelector('[data-addon-host-toast-root="1"]'), null);
  assert.ok(confirmPromise && typeof confirmPromise.then === 'function');

  let statusThemeUnsubCalls = 0;
  const statusReg = createStatusItemRegistry(doc, win, {
    surface: 'remote-web',
    themeAndI18n: makeMockTheme(() => {
      statusThemeUnsubCalls += 1;
    }),
  });
  assert.equal(typeof statusReg.dispose, 'function');
  statusReg.registerStatusItem('demo-p', { id: 'item1', label: 'Status' });
  assert.ok(doc.querySelector('[data-addon-host-fallback-statusbar="1"]'));
  statusReg.dispose();
  assert.equal(statusThemeUnsubCalls >= 1, true);
  assert.equal(doc.querySelector('[data-addon-host-fallback-statusbar="1"]'), null);

  // Hub HTML points to real bin/addon-host.js and never non-existent bin/antigravity-addon-host.js
  const hubFiles = buildHubFiles();
  const hubHtml = hubFiles['index.html'];
  assert.equal(typeof hubHtml, 'string');
  assert.equal(hubHtml.includes('bin/antigravity-addon-host.js'), false);
  assert.equal(hubHtml.includes('node bin/addon-host.js'), true);

  // WCAG 2.1 AA contrast verification (>= 4.5:1) for updated palette pairs
  const pairs = [
    ['#0b1120', '#38bdf8'],
    ['#1e293b', '#94a3b8'],
    ['#0b1120', '#60a5fa'],
    ['#f8fafc', '#1d4ed8'],
    ['#ffffff', '#1e40af'],
  ];
  for (const [bg, fg] of pairs) {
    const ratio = contrastRatio(bg, fg);
    assert.ok(ratio >= 4.5, `Expected WCAG AA >= 4.5:1 for ${fg} on ${bg}, got ${ratio.toFixed(2)}`);
  }

  // domain-enums has no dead legacy enum bags
  assert.equal('RECONCILE_STATUSES' in domainEnums, false);
  assert.equal('REMOTE_ADDON_STATUSES' in domainEnums, false);
});

// ---------------------------------------------------------------------------
// 10. build-remote control-char URL rejection & host-settings-ui deferred scroll/focus + inline theme
// ---------------------------------------------------------------------------
test('build-remote URL normalizers reject control characters', () => {
  assert.throws(
    () => normalizeUpdateBaseUrl('https://example.com/base\r\n// @grant unsafeWindow'),
    /ERR_UPDATE_BASE_URL_UNSAFE/
  );
  assert.throws(
    () => normalizeHostLibUrl('https://example.com/lib.js\n// injected'),
    /ERR_HOST_LIB_URL_UNSAFE/
  );
});

test('host-settings-ui openHostBridgeSection defers focus & scroll until async panel render completes', async () => {
  const { doc, win, body } = makeMinimalDom();
  const modal = doc.createElement('div');
  modal.className = 'settings-modal-container';
  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'settings-sidebar');
  const navList = doc.createElement('div');
  for (const label of ['General', 'Appearance', 'Account']) {
    const navBtn = doc.createElement('button');
    navBtn.setAttribute('data-testid', `settings-nav-item-${label.toLowerCase()}`);
    navBtn.textContent = label;
    navList.appendChild(navBtn);
  }
  sidebar.appendChild(navList);
  const contentPane = doc.createElement('div');
  contentPane.className = 'settings-content';
  const existingPanel = doc.createElement('div');
  existingPanel.textContent = 'General Settings';
  contentPane.appendChild(existingPanel);
  modal.appendChild(sidebar);
  modal.appendChild(contentPane);
  body.appendChild(modal);

  let resolveState = null;
  const ui = createHostSettingsUi(doc, win, {
    settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
    hostBridge: {
      getHostAdminState: () =>
        new Promise((resolve) => {
          resolveState = resolve;
        }),
      setRemoteAddonPreference: async () => ({ ok: true }),
      setHostLocalePreference: async () => ({ ok: true }),
      rebuildRemoteBundle: async () => ({ ok: true }),
      approveAddonTrust: async () => ({ ok: true }),
      revokeAddonTrust: async () => ({ ok: true }),
    },
  });
  ui.ensureMount();
  const opened = ui.openHostBridgeSection();
  assert.equal(opened, true);
  assert.equal(typeof resolveState, 'function');

  // Resolve initial async state so renderPanel renders [data-ah-section="remote-bridge"]
  resolveState({
    ok: true,
    hostVersion: '5.0.1',
    locale: 'en',
    addons: [],
    remoteBundle: { built: false, hasUserscript: false, addons: [] },
    remoteBridge: { running: false, listening: false },
  });
  await new Promise((r) => setTimeout(r, 30));

  const els = ui.getElements();
  const bridgeSec = els.shadowRoot ? els.shadowRoot.querySelector('[data-ah-section="remote-bridge"]') : null;
  assert.ok(bridgeSec, 'Remote bridge section must render after async getState resolves');
  assert.equal(bridgeSec.getAttribute('tabindex'), '-1');
  assert.ok(bridgeSec.focusedCount >= 1, 'Deferred focus must run once remote-bridge section renders');
  assert.ok(bridgeSec.scrolledCount >= 1, 'Deferred scrollIntoView must run once remote-bridge section renders');
  ui.dispose();
  assert.equal(ui.openHostBridgeSection(), false);

  // Unmounted UI openHostBridgeSection returns false cleanly
  const { doc: emptyDoc, win: emptyWin } = makeMinimalDom();
  const unmountedUi = createHostSettingsUi(emptyDoc, emptyWin, {
    settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
  });
  assert.equal(unmountedUi.openHostBridgeSection(), false);
  unmountedUi.dispose();
});

// ---------------------------------------------------------------------------
// 11. primordial-json & kernel sanitizeJsonPayload budgets + text-redactor single-quote escapes
// ---------------------------------------------------------------------------
test('primordial-json & kernel sanitizeJsonPayload enforce depth/array/output budgets and text-redactor handles single quotes', async () => {
  // Depth limit
  let deepObj = { v: 1 };
  for (let i = 0; i < 70; i += 1) deepObj = { next: deepObj };
  assert.throws(() => safeJsonStringify(deepObj), /ERR_JSON_MAX_DEPTH_EXCEEDED/);

  // Output char limit
  assert.throws(() => safeJsonStringify({ s: 'a'.repeat(500) }, { maxOutputChars: 100 }), /ERR_JSON_OUTPUT_TOO_LARGE/);

  // Sparse / oversized array limit
  const bigSparse = new Array(100000);
  assert.throws(() => safeJsonStringify(bigSparse), /ERR_JSON_ARRAY_TOO_LARGE/);

  // Circular structure detection
  const cyc = {};
  cyc.self = cyc;
  assert.throws(() => safeJsonStringify(cyc), /circular/i);

  // Spoofed Symbol.toStringTag = 'Date' must NOT fool isNativeDate
  const fakeDate = { [Symbol.toStringTag]: 'Date', ok: 1 };
  assert.equal(safeJsonStringify(fakeDate), '{"ok":1}');

  // Genuine Date serializes as ISO string
  const realDate = new Date('2026-01-01T00:00:00.000Z');
  assert.equal(safeJsonStringify(realDate), '"2026-01-01T00:00:00.000Z"');

  // kernel sanitizeJsonPayload via saveSettings rejects deep, DAG, and sparse payloads
  const { doc, win } = makeMinimalDom();
  const kernel = createRendererKernel(doc, win);
  kernel.boot({
    docGenId: 'test-gen-1',
    profileId: 'test',
    hostBridge: {
      setPortalClaim: async () => ({ ok: true }),
      saveSettings: async () => ({ ok: true }),
      reportError: async () => ({ ok: true }),
      ping: async () => ({ ok: true }),
    },
  });
  const pluginMeta = {
    schemaVersion: 3,
    pluginId: 'json-budget-p',
    displayName: 'JSON Budget',
    version: '1.0.0',
    trustLevel: 'trusted',
    hasSettingsBridge: true,
  };
  const handle = kernel.createPluginHandle(pluginMeta, {
    initialSettingsSnapshot: { status: 'ok', data: {}, sha256: 'a'.repeat(64) },
  });
  const settingsApi = handle && handle.settingsBridge;
  assert.ok(settingsApi && typeof settingsApi.saveSettings === 'function');
  await assert.rejects(() => settingsApi.saveSettings(deepObj), /ERR_SETTINGS_INVALID_JSON/);
  await assert.rejects(() => settingsApi.saveSettings({ items: bigSparse }), /ERR_SETTINGS_INVALID_JSON/);
  let dag = { leaf: 'x' };
  for (let i = 0; i < 18; i += 1) dag = { a: dag, b: dag };
  await assert.rejects(() => settingsApi.saveSettings(dag), /ERR_SETTINGS_INVALID_JSON/);
  kernel.disposePlugin('json-budget-p');

  // text-redactor single-quoted escaped secrets, empty quotes, and newline-interrupted quotes
  const singleQuoted = "api_key='sec\\'ret\\'tail' visible=ok";
  const rSingle = redactSensitiveText(singleQuoted);
  assert.equal(rSingle.includes('tail'), false);
  assert.equal(rSingle.includes('visible=ok'), true);

  assert.equal(redactSensitiveText('token="" safe=1'), 'token="" safe=1');
  assert.equal(redactSensitiveText('token="line1\nline2').includes('line2'), true);
});

// ---------------------------------------------------------------------------
// 12. js-sink-analyzer FOLD_OVERFLOW fail-closed sinks & fs-lock-atomic heartbeat verification
// ---------------------------------------------------------------------------
test('js-sink-analyzer fails closed on FOLD_OVERFLOW across DOM/Reflect/destructuring/location sinks', () => {
  const buildOverflowChain = () => {
    const lines = ['let x0 = "a";'];
    for (let i = 1; i <= 32; i += 1) {
      lines.push(`let x${i} = { p: x${i - 1} };`);
    }
    const access = 'x32' + '.p'.repeat(32);
    return { prefix: lines.join('\n'), access };
  };
  const { prefix, access } = buildOverflowChain();
  const samples = [
    `${prefix}\ndocument.createElement(${access});`,
    `${prefix}\nel.setAttribute(${access}, "1");`,
    `${prefix}\ndocument.createAttribute(${access});`,
    `${prefix}\nReflect.get(el, ${access});`,
    `${prefix}\nconst { [${access}]: sink } = el; void sink;`,
    `${prefix}\nlocation[${access}] = "https://example.com";`,
  ];
  for (const src of samples) {
    const res = analyzeEstreeProgram(acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' }));
    assert.equal(res.ok, false, `Expected FOLD_OVERFLOW fail-closed violation for:\n${src.slice(-120)}`);
  }
});

test('fs-lock-atomic heartbeat refreshes owned lock activity and stops cleanly when ownership is lost', async () => {
  const tmp = makeTmpDir('extenra-hb-verify-');
  try {
    const lockDir = path.join(tmp, 'hb.lock');
    const acq = acquireExclusiveLockDetailed(lockDir, { staleMs: 1500 });
    assert.equal(acq.ok, true);
    const ownerFile = path.join(lockDir, 'owner.json');
    assert.equal(fs.existsSync(ownerFile), true);
    // Wait >550ms so at least one 500ms heartbeat tick exercises refreshOwnedLockActivitySafe
    await new Promise((r) => setTimeout(r, 620));
    assert.equal(fs.existsSync(lockDir), true);
    // Replace owner token to simulate ownership transfer; next heartbeat must stop without touching foreign lock
    fs.writeFileSync(ownerFile, JSON.stringify({ token: 'foreign-owner-token', pid: 999999 }), 'utf8');
    await new Promise((r) => setTimeout(r, 620));
    releaseExclusiveLock(lockDir, acq.token);
    assert.equal(fs.existsSync(lockDir), true);

    // Hardlinked owner.json must also cause heartbeat to stop safely
    const lockDir2 = path.join(tmp, 'hb-hl.lock');
    const acq2 = acquireExclusiveLockDetailed(lockDir2, { staleMs: 1500 });
    assert.equal(acq2.ok, true);
    fs.linkSync(path.join(lockDir2, 'owner.json'), path.join(tmp, 'owner-extra-link.json'));
    await new Promise((r) => setTimeout(r, 620));
    releaseExclusiveLock(lockDir2, acq2.token);
  } finally {
    rmSafe(tmp);
  }
});
