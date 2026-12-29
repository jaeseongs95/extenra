'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

const {
  isCommandOnPath,
  normalizeHostLocaleValue,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  resolveServeRemoteCommand,
  readRemotePreferencesFile,
  writeRemotePreferencesFileAtomic,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');
const {
  loadRawManifestsFromDir,
  createHostRuntimeController,
  initMain,
} = require('../../src/runtime/main/init-main');
const { snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');
const { lstatSafeNoFollow } = require('../../src/runtime/main/github-addon-installer');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { IPC_CHANNELS, MAIN_INIT_SYMBOL } = require('../../src/runtime/shared/constants');
const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');
const { createTestHost } = require('../../packages/sdk/src');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UI');

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitForCondition(predicate, label = 'condition', timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

function rmSafe(targetPath) {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function createDirLink(targetDir, linkPath) {
  // Windows unprivileged NTFS junction works without Developer Mode or Administrator rights.
  fs.symlinkSync(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

function findByAttr(rootEl, attr, val) {
  const queue = [rootEl];
  while (queue.length > 0) {
    const n = queue.shift();
    if (n && typeof n.getAttribute === 'function' && n.getAttribute(attr) === val) return n;
    for (const c of (n && n.children) || []) queue.push(c);
  }
  return null;
}

function findAllByAttr(rootEl, attr) {
  const found = [];
  const queue = [rootEl];
  while (queue.length > 0) {
    const n = queue.shift();
    if (n && typeof n.getAttribute === 'function' && n.getAttribute(attr) !== null) found.push(n);
    for (const c of (n && n.children) || []) queue.push(c);
  }
  return found;
}

function collectText(el) {
  if (!el) return '';
  if (el.nodeType === 3) return String(el.nodeValue !== undefined ? el.nodeValue : el.textContent || '');
  const children = el.childNodes && el.childNodes.length > 0 ? el.childNodes : el.children || [];
  if (children.length === 0) return String(el.textContent || '');
  return children.map((c) => collectText(c)).join('');
}

function mountSettingsUiHarness({ hostBridge, lang = 'en', winExtra = {} } = {}) {
  const th = createTestHost({ surface: 'desktop', hostVersion: '3.7.2' });
  const { doc, win } = th;
  Object.assign(win, winExtra);
  if (doc.documentElement) doc.documentElement.lang = lang;

  const capturedShadows = [];
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreateElement(tag);
    const origAttach = el.attachShadow.bind(el);
    el.attachShadow = (init) => {
      const sr = origAttach(init);
      capturedShadows.push({ el, sr });
      return sr;
    };
    return el;
  };

  const sModal = doc.createElement('div');
  const sAside = doc.createElement('aside');
  const sNav = doc.createElement('div');
  const sAccountBtn = doc.createElement('button');
  sAccountBtn.textContent = lang === 'ko' ? '계정' : 'Account';
  const sGeneralBtn = doc.createElement('button');
  sGeneralBtn.textContent = lang === 'ko' ? '일반' : 'General';
  sNav.appendChild(sAccountBtn);
  sNav.appendChild(sGeneralBtn);
  sAside.appendChild(sNav);
  const sMain = doc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 });
  doc.body.appendChild(sModal);

  const hs = createHostSettingsUi(doc, win, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge,
  });
  assert.equal(hs.start(), true);

  async function open() {
    const addonNavBtn = sNav.children.find(
      (b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온')
    );
    assert.ok(addonNavBtn, 'Addon Manager nav button must be mounted');
    addonNavBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 25));
    const mainShadow = capturedShadows.length > 0 ? capturedShadows[capturedShadows.length - 1].sr : null;
    assert.ok(mainShadow, 'Shadow root must be attached');
    return mainShadow;
  }

  return { hs, doc, win, sNav, open, getShadow: () => capturedShadows[capturedShadows.length - 1]?.sr || null };
}

// ============================================================================
// 1. host-admin-service.js: Main Hook Trust Digests, TOCTOU, lstatSafeNoFollow
// ============================================================================

test('TC-V372-ADM-01: getState computes liveMainHookBundleSha256, detects ERR_TRUST_MAIN_HOOK_SHA_MISMATCH & ERR_MAIN_HOOK_SNAPSHOT_FAILED', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0069', async () => {
  const root = makeTmpDir('extenra-v372-mh-');
  const outsideDir = makeTmpDir('extenra-v372-outside-');
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    const pluginDir = path.join(pluginsRootDir, 'mh-trusted');
    const trustPolicyPath = path.join(root, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'escape.js'), 'module.exports = 1;\n', 'utf8');

    const rendererSrc = 'module.exports = function () { globalThis.__mhRenderer = 1; };\n';
    const mainHookSrcV1 = 'module.exports = { register() { return "v1"; } };\n';
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), rendererSrc, 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'main-hook.js'), mainHookSrcV1, 'utf8');

    const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const manifest = {
      schemaVersion: 4,
      pluginId: 'mh-trusted',
      displayName: 'Main Hook Trusted',
      version: '1.2.0',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererBundle: bundleSpec, mainHookScript: 'main-hook.js' },
      compatibility: { hostProfile: 'test-desktop', minHostVersion: '3.0.0' },
    };
    const manifestPath = path.join(addonsDir, 'mh-trusted.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

    const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const expectedRendererBundleSha = snapshotRendererBundleInMemory(pluginDir, bundleSpec, { mainHookScript: 'main-hook.js' }).bundleSha256;
    const expectedBundleShaV1 = snapshotPluginBundleInMemory(pluginDir).bundleSha256;

    const svc = createHostAdminService({
      hostVersion: '6.0.0',
      profile: { id: 'test-desktop', remoteProfileId: 'test-remote', remoteSupportedCapabilities: ['renderer'] },
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      fsPort: createNodeFileSystemPort(),
      loadRawManifests: () => [{ source: manifestPath, manifest }],
      planDesktopAddons: () => ({
        active: [
          {
            pluginId: 'mh-trusted',
            manifest,
            resolvedEntries: {
              pluginRootDir: pluginDir,
              rendererBundleRoot: path.join(pluginDir, 'src'),
              rendererBundleEntryFile: path.join(pluginDir, 'src', 'index.js'),
              mainHookScript: path.join(pluginDir, 'main-hook.js'),
            },
          },
        ],
        disabled: [],
        rejected: [],
      }),
      readCurrentPolicy: () => {
        if (!fs.existsSync(trustPolicyPath)) return { schemaVersion: 2, approved: {} };
        return JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8'));
      },
    });

    // 1. Before approval: live hashes computed, trustApproved=false
    const s0 = svc.getState();
    const rec0 = s0.addons.find((a) => a.pluginId === 'mh-trusted');
    assert.ok(rec0);
    assert.equal(rec0.hasMainHook, true);
    assert.equal(rec0.liveRendererBundleSha256, expectedRendererBundleSha);
    assert.equal(rec0.liveMainHookBundleSha256, expectedBundleShaV1);
    assert.equal(rec0.approvedMainHookBundleSha256, null);
    assert.equal(rec0.trustApproved, false);
    assert.equal(rec0.trustRejectReason, 'ERR_TRUST_POLICY_NOT_APPROVED');
    assert.equal(rec0.desktopStatus, 'rejected');

    // 2. Approve with matching renderer + mainHook bundle hashes
    const approveRes = await svc.approveAddonTrust('mh-trusted', {
      expectedRendererBundleSha256: expectedRendererBundleSha,
      expectedMainHookBundleSha256: expectedBundleShaV1,
      requireExpectedHashes: true,
    });
    assert.equal(approveRes.ok, true);
    assert.equal(approveRes.record.rendererBundleSha256, expectedRendererBundleSha);
    assert.equal(approveRes.record.mainHookBundleSha256, expectedBundleShaV1);

    const savedPolicy = JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8'));
    assert.equal(savedPolicy.approved['mh-trusted'].mainHookBundleSha256, expectedBundleShaV1);

    const rec1 = approveRes.state.addons.find((a) => a.pluginId === 'mh-trusted');
    assert.equal(rec1.trustApproved, true);
    assert.equal(rec1.trustRejectReason, null);
    assert.equal(rec1.approvedMainHookBundleSha256, expectedBundleShaV1);
    assert.equal(rec1.desktopStatus, 'active');

    // 3. Mutate main-hook.js on disk while renderer bundle stays identical -> ERR_TRUST_MAIN_HOOK_SHA_MISMATCH
    fs.writeFileSync(path.join(pluginDir, 'main-hook.js'), 'module.exports = { register() { return "tampered"; } };\n', 'utf8');
    const expectedBundleShaV2 = snapshotPluginBundleInMemory(pluginDir).bundleSha256;
    assert.notEqual(expectedBundleShaV2, expectedBundleShaV1);

    const s2 = svc.getState();
    const rec2 = s2.addons.find((a) => a.pluginId === 'mh-trusted');
    assert.equal(rec2.liveRendererBundleSha256, expectedRendererBundleSha);
    assert.equal(rec2.liveMainHookBundleSha256, expectedBundleShaV2);
    assert.equal(rec2.approvedMainHookBundleSha256, expectedBundleShaV1);
    assert.equal(rec2.trustApproved, false);
    assert.equal(rec2.trustRejectReason, 'ERR_TRUST_MAIN_HOOK_SHA_MISMATCH');
    assert.equal(rec2.desktopStatus, 'rejected');

    // 4. Introduce directory junction escaping pluginDir -> snapshot fails -> ERR_MAIN_HOOK_SNAPSHOT_FAILED
    const escapeLink = path.join(pluginDir, 'escape-junction');
    createDirLink(outsideDir, escapeLink);
    try {
      const s3 = svc.getState();
      const rec3 = s3.addons.find((a) => a.pluginId === 'mh-trusted');
      assert.equal(rec3.liveMainHookBundleSha256, null);
      assert.equal(rec3.trustApproved, false);
      assert.equal(rec3.trustRejectReason, 'ERR_MAIN_HOOK_SNAPSHOT_FAILED');

      const snapFailApprove = await svc.approveAddonTrust('mh-trusted', {
        expectedRendererBundleSha256: expectedRendererBundleSha,
        expectedMainHookBundleSha256: expectedBundleShaV2,
        requireExpectedHashes: true,
      });
      assert.equal(snapFailApprove.ok, false);
      assert.equal(snapFailApprove.reason, 'ERR_MAIN_HOOK_SNAPSHOT_FAILED');
      assert.equal(snapFailApprove.error, undefined, 'Zero-Raw-Echo must not expose raw internal error details');
    } finally {
      fs.unlinkSync(escapeLink);
    }
  } finally {
    rmSafe(root);
    rmSafe(outsideDir);
  }
}));

test('TC-V372-ADM-02: approveAddonTrust enforces requireExpectedHashes & TOCTOU guards and handles validation/revoke error paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0070', async () => {
  const root = makeTmpDir('extenra-v372-approve-');
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    const pluginDir = path.join(pluginsRootDir, 'sec-plugin');
    const trustPolicyPath = path.join(root, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginDir, { recursive: true });

    const rendererSrc = 'module.exports = function () { console.log("sec"); };\n';
    const hookSrc = 'module.exports = () => {};\n';
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), rendererSrc, 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'hook.js'), hookSrc, 'utf8');

    const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const manifest = {
      schemaVersion: 4,
      pluginId: 'sec-plugin',
      version: '2.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererBundle: bundleSpec, mainHookScript: 'hook.js' },
    };
    fs.writeFileSync(path.join(addonsDir, 'sec-plugin.json'), JSON.stringify(manifest), 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'broken-json.json'), '{bad json', 'utf8');

    const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const rendererBundleSha = snapshotRendererBundleInMemory(pluginDir, bundleSpec, { mainHookScript: 'hook.js' }).bundleSha256;
    const mainHookSha = snapshotPluginBundleInMemory(pluginDir).bundleSha256;
    const diags = [];
    let notifyThrows = false;
    let notifyCount = 0;

    const svc = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      loadRawManifests: () => [{ source: path.join(addonsDir, 'sec-plugin.json'), manifest }],
      onPolicyOrAddonsChanged: async () => {
        notifyCount += 1;
        if (notifyThrows) throw new Error('NOTIFY_BOOM');
      },
      recordDiag: (lvl, code, detail) => diags.push({ lvl, code, detail }),
    });

    // Missing expectedRendererBundleSha256 when requireExpectedHashes: true
    const missRen = await svc.approveAddonTrust('sec-plugin', { requireExpectedHashes: true });
    assert.equal(missRen.ok, false);
    assert.equal(missRen.reason, 'ERR_TRUST_RENDERER_SHA_REQUIRED');
    assert.equal(missRen.liveRendererBundleSha256, rendererBundleSha);

    // Mismatched expectedRendererBundleSha256
    const badRen = await svc.approveAddonTrust('sec-plugin', {
      expectedRendererBundleSha256: '0'.repeat(64),
      expectedMainHookBundleSha256: mainHookSha,
      requireExpectedHashes: true,
    });
    assert.equal(badRen.ok, false);
    assert.equal(badRen.reason, 'ERR_TRUST_SHA_CHANGED');
    assert.equal(badRen.liveRendererBundleSha256, rendererBundleSha);

    // Missing expectedMainHookBundleSha256 when requireExpectedHashes: true
    const missMh = await svc.approveAddonTrust('sec-plugin', {
      expectedRendererBundleSha256: rendererBundleSha,
      requireExpectedHashes: true,
    });
    assert.equal(missMh.ok, false);
    assert.equal(missMh.reason, 'ERR_TRUST_MAIN_HOOK_SHA_REQUIRED');
    assert.equal(missMh.liveMainHookBundleSha256, mainHookSha);

    // Mismatched expectedMainHookBundleSha256 (TOCTOU defense)
    const badMh = await svc.approveAddonTrust('sec-plugin', {
      expectedRendererBundleSha256: rendererBundleSha,
      expectedMainHookBundleSha256: 'f'.repeat(64),
      requireExpectedHashes: true,
    });
    assert.equal(badMh.ok, false);
    assert.equal(badMh.reason, 'ERR_TRUST_MAIN_HOOK_SHA_CHANGED');
    assert.equal(badMh.liveMainHookBundleSha256, mainHookSha);

    // Validation & failure branches
    assert.equal((await svc.approveAddonTrust('../evil')).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal((await svc.approveAddonTrust('not-registered')).reason, 'ERR_MANIFEST_NOT_REGISTERED');
    assert.equal((await svc.approveAddonTrust('broken-json')).reason, 'ERR_MANIFEST_INVALID_JSON');

    // Missing plugin dir
    fs.writeFileSync(
      path.join(addonsDir, 'no-dir.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'no-dir',
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      }),
      'utf8'
    );
    assert.equal((await svc.approveAddonTrust('no-dir')).reason, 'ERR_PLUGIN_DIR_NOT_FOUND');

    // Missing rendererBundle entry file
    fs.mkdirSync(path.join(pluginsRootDir, 'no-ren', 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(addonsDir, 'no-ren.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'no-ren',
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'missing.js', format: 'cjs' } },
      }),
      'utf8'
    );
    assert.equal((await svc.approveAddonTrust('no-ren')).reason, 'ERR_BUNDLE_MODULE_NOT_FOUND');

    // Corrupted trust-policy.json rejected on approve & revoke
    fs.writeFileSync(trustPolicyPath, '[]', 'utf8');
    assert.equal(
      (
        await svc.approveAddonTrust('sec-plugin', {
          expectedRendererBundleSha256: rendererBundleSha,
          expectedMainHookBundleSha256: mainHookSha,
          requireExpectedHashes: true,
        })
      ).reason,
      'ERR_TRUST_POLICY_CORRUPTED'
    );
    assert.equal((await svc.revokeAddonTrust('sec-plugin')).reason, 'ERR_TRUST_POLICY_CORRUPTED');
    fs.unlinkSync(trustPolicyPath);

    // Successful approve even when onPolicyOrAddonsChanged throws -> activatedLive=false + diag recorded
    notifyThrows = true;
    const okRes = await svc.approveAddonTrust('sec-plugin', {
      expectedRendererBundleSha256: rendererBundleSha,
      expectedMainHookBundleSha256: mainHookSha,
      requireExpectedHashes: true,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.activatedLive, false);
    assert.equal(notifyCount, 1);
    assert.ok(diags.some((d) => d.code === 'POLICY_CHANGE_NOTIFY_ERR'));

    // Revoke existing & revoke non-existing
    notifyThrows = false;
    const rev1 = await svc.revokeAddonTrust('sec-plugin');
    assert.equal(rev1.ok, true);
    assert.equal(rev1.revoked, true);
    const rev2 = await svc.revokeAddonTrust('sec-plugin');
    assert.equal(rev2.ok, true);
    assert.equal(rev2.revoked, false);
    assert.equal((await svc.revokeAddonTrust('bad/id')).reason, 'ERR_INVALID_PLUGIN_ID');

    // Unconfigured trustPolicyPath
    const noPathSvc = createHostAdminService({});
    assert.equal((await noPathSvc.approveAddonTrust('sec-plugin')).reason, 'ERR_TRUST_POLICY_PATH_UNCONFIGURED');
    assert.equal((await noPathSvc.revokeAddonTrust('sec-plugin')).reason, 'ERR_TRUST_POLICY_PATH_UNCONFIGURED');
  } finally {
    rmSafe(root);
  }
}));

test('TC-V372-ADM-03: lstatSafeNoFollow & NTFS junction/non-regular file safety across preferences, CLI meta, bundle status, and trust approval', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0071', async () => {
  const root = makeTmpDir('extenra-v372-fs-');
  const outsideDir = makeTmpDir('extenra-v372-fs-out-');
  try {
    // Direct lstatSafeNoFollow checks
    assert.equal(lstatSafeNoFollow(path.join(root, 'does-not-exist')), null);
    const regFile = path.join(root, 'regular.txt');
    fs.writeFileSync(regFile, 'hello', 'utf8');
    const regStat = lstatSafeNoFollow(regFile);
    assert.ok(regStat && regStat.isFile() && !regStat.isSymbolicLink());

    // Create a junction pointing to outsideDir
    const junctionPath = path.join(root, 'link-dir');
    createDirLink(outsideDir, junctionPath);
    const jStat = lstatSafeNoFollow(junctionPath);
    assert.ok(jStat && jStat.isSymbolicLink(), 'NTFS junction / dir symlink must be detected as symbolic link without following');

    // Non-regular / junction paths rejected cleanly by all host-admin-service readers & writers
    assert.equal(readHostCliMetaFile(junctionPath).error, 'ERR_HOST_CLI_META_NON_REGULAR_OR_SYMLINK');
    assert.equal(readHostCliMetaFile(null).exists, false);
    assert.equal(readRemotePreferencesFile(junctionPath).error, 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK');
    assert.equal(readRemotePreferencesFile(null).exists, false);
    assert.equal(writeRemotePreferencesFileAtomic(junctionPath, { schemaVersion: 1 }).reason, 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK');
    assert.equal(writeRemotePreferencesFileAtomic(null, {}).reason, 'ERR_REMOTE_PREFS_PATH_MISSING');
    assert.equal(readHostPreferencesFile(junctionPath).error, 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK');
    assert.equal(readHostPreferencesFile(null).exists, false);
    assert.equal(writeHostPreferencesFileAtomic(junctionPath, { schemaVersion: 1 }).reason, 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK');

    // Remote bundle status rejects junction dist directory
    fs.writeFileSync(path.join(outsideDir, 'build-manifest.json'), JSON.stringify({ buildSha8: '12345678', addons: [] }), 'utf8');
    assert.equal(readRemoteBundleStatus(junctionPath).built, false);
    // Rejects non-file build-manifest.json & invalid JSON root
    const badDist = path.join(root, 'bad-dist');
    fs.mkdirSync(path.join(badDist, 'build-manifest.json'), { recursive: true });
    assert.equal(readRemoteBundleStatus(badDist).built, false);
    const badJsonDist = path.join(root, 'bad-json-dist');
    fs.mkdirSync(badJsonDist, { recursive: true });
    fs.writeFileSync(path.join(badJsonDist, 'build-manifest.json'), JSON.stringify({ addons: [] }), 'utf8');
    assert.equal(readRemoteBundleStatus(badJsonDist).built, false);
    fs.writeFileSync(path.join(badJsonDist, 'build-manifest.json'), '{broken', 'utf8');
    assert.equal(readRemoteBundleStatus(badJsonDist).built, false);

    // Extension manifest parse error leaves hasExtension=false and omits retired bookmarklet metadata
    const bmDist = path.join(root, 'bm-dist');
    fs.mkdirSync(path.join(bmDist, 'extension'), { recursive: true });
    fs.writeFileSync(path.join(bmDist, 'extension', 'manifest.json'), '{bad', 'utf8');
    fs.writeFileSync(path.join(bmDist, 'extension', 'content-script.js'), '// cs', 'utf8');
    fs.writeFileSync(
      path.join(bmDist, 'build-manifest.json'),
      JSON.stringify({ buildSha8: 'abcd1234', addons: [] }),
      'utf8'
    );
    const bmStatus = readRemoteBundleStatus(bmDist);
    assert.equal(bmStatus.built, true);
    assert.equal(bmStatus.hasExtension, false);
    assert.equal(bmStatus.hasBookmarklet, undefined);

    // approveAddonTrust rejects junction plugin directory
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'renderer.js'), '/* out */', 'utf8');
    const linkedPluginDir = path.join(pluginsRootDir, 'junc-plugin');
    createDirLink(outsideDir, linkedPluginDir);
    fs.writeFileSync(
      path.join(addonsDir, 'junc-plugin.json'),
      JSON.stringify({ schemaVersion: 3, pluginId: 'junc-plugin', entry: { rendererScript: 'renderer.js' } }),
      'utf8'
    );
    const svc = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      trustPolicyPath: path.join(root, 'tp.json'),
    });
    const juncRes = await svc.approveAddonTrust('junc-plugin');
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.reason, 'ERR_PLUGIN_DIR_NOT_FOUND');

    // Size cap & invalid JSON root checks for CLI meta, remote prefs, host prefs
    const bigMeta = path.join(root, 'big-cli.json');
    fs.writeFileSync(bigMeta, 'x'.repeat(20000), 'utf8');
    assert.equal(readHostCliMetaFile(bigMeta).error, 'ERR_HOST_CLI_META_TOO_LARGE');

    const arrMeta = path.join(root, 'arr-cli.json');
    fs.writeFileSync(arrMeta, '[]', 'utf8');
    assert.equal(readHostCliMetaFile(arrMeta).error, 'ERR_HOST_CLI_META_INVALID_ROOT');

    const badCliPathMeta = path.join(root, 'badpath-cli.json');
    fs.writeFileSync(badCliPathMeta, JSON.stringify({ cliEntryPath: path.join(root, 'missing-cli.js') }), 'utf8');
    assert.equal(readHostCliMetaFile(badCliPathMeta).error, 'ERR_HOST_CLI_ENTRY_MISSING');

    const okCliFile = path.join(root, 'cli.js');
    fs.writeFileSync(okCliFile, '// cli', 'utf8');
    const missingNodeMeta = path.join(root, 'missnode-cli.json');
    fs.writeFileSync(
      missingNodeMeta,
      JSON.stringify({ cliEntryPath: okCliFile, nodeExecPath: path.join(root, 'no-such-node.exe') }),
      'utf8'
    );
    const parsedMeta = readHostCliMetaFile(missingNodeMeta);
    assert.equal(parsedMeta.ok, true);
    assert.equal(parsedMeta.nodeExecPath, null);

    const bigRemotePrefs = path.join(root, 'big-rprefs.json');
    fs.writeFileSync(bigRemotePrefs, 'x'.repeat(70000), 'utf8');
    assert.equal(readRemotePreferencesFile(bigRemotePrefs).error, 'ERR_REMOTE_PREFS_TOO_LARGE');

    const arrRemotePrefs = path.join(root, 'arr-rprefs.json');
    fs.writeFileSync(arrRemotePrefs, '[]', 'utf8');
    assert.equal(readRemotePreferencesFile(arrRemotePrefs).error, 'ERR_REMOTE_PREFS_INVALID_ROOT');

    const boolRemotePrefs = path.join(root, 'bool-rprefs.json');
    fs.writeFileSync(boolRemotePrefs, JSON.stringify({ addons: { 'p-bool': false, '../bad': true } }), 'utf8');
    const parsedRPrefs = readRemotePreferencesFile(boolRemotePrefs);
    assert.equal(parsedRPrefs.ok, true);
    assert.deepEqual(parsedRPrefs.addons['p-bool'], { enabled: false, updatedAt: null });
    assert.equal(parsedRPrefs.addons['../bad'], undefined);

    const bigHostPrefs = path.join(root, 'big-hprefs.json');
    fs.writeFileSync(bigHostPrefs, 'x'.repeat(20000), 'utf8');
    assert.equal(readHostPreferencesFile(bigHostPrefs).error, 'ERR_HOST_PREFS_TOO_LARGE');

    const arrHostPrefs = path.join(root, 'arr-hprefs.json');
    fs.writeFileSync(arrHostPrefs, '[]', 'utf8');
    assert.equal(readHostPreferencesFile(arrHostPrefs).error, 'ERR_HOST_PREFS_INVALID_ROOT');

    // Oversized atomic write rejected
    const oversizedWrite = writeHostPreferencesFileAtomic(path.join(root, 'oversize.json'), {
      blob: 'a'.repeat(20000),
    });
    assert.equal(oversizedWrite.ok, false);
    assert.equal(oversizedWrite.reason, 'ERR_HOST_PREFS_TOO_LARGE');

    // normalizeHostLocaleValue & isCommandOnPath & resolveServeRemoteCommand edge cases
    assert.equal(normalizeHostLocaleValue('ko-KR'), 'ko');
    assert.equal(normalizeHostLocaleValue('en-US'), 'en');
    assert.equal(normalizeHostLocaleValue('fr-CA'), 'fr-CA');
    assert.equal(normalizeHostLocaleValue('   '), null);
    assert.equal(normalizeHostLocaleValue('bad locale!'), null);
    assert.equal(normalizeHostLocaleValue(123), null);
    assert.equal(isCommandOnPath('bad;cmd'), false);
    const serveRes = resolveServeRemoteCommand({ cliEntryPath: okCliFile, pathEnv: '' });
    assert.equal(serveRes.source, 'cli-entry');
    assert.ok(serveRes.command.includes('--serve-remote'));
    const buildMissingCli = resolveBuildRemoteCommand({ cliEntryPath: path.join(root, 'no.js'), pathEnv: '' });
    assert.equal(buildMissingCli.source, 'fallback');
  } finally {
    rmSafe(root);
    rmSafe(outsideDir);
  }
}));

test('TC-V372-ADM-04: host preferences, net approvals, remote bridge, rebuild dedupe, GitHub install, and update manager forwarding', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0072', async () => {
  const root = makeTmpDir('extenra-v372-svc-');
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    const hostPrefsPath = path.join(root, 'host-preferences.json');
    const remotePrefsPath = path.join(root, 'remote-preferences.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    let bridgeConfig = { enabled: false, port: 19384, bindHost: '127.0.0.1', publicUrl: '', pairingCode: 'ag-bridge-v1:testcode' };
    let clipboardText = null;
    let clipboardThrows = false;
    let buildCalls = 0;
    let releaseBuild = null;
    let releaseGh = null;
    let notifyCount = 0;
    const recordedSources = [];
    const updateCalls = [];

    const mockUpdateManager = {
      getCachedState: () => ({
        host: { currentVersion: '3.7.2', latestVersion: '3.8.0', updateAvailable: true },
        plugins: {},
        pluginSources: {},
        trustedSources: { trustedOwners: ['jaeseongs95'], trustedRepos: [], autoUpdate: { enabled: true } },
      }),
      getPluginSources: () => ({}),
      recordPluginSource: (pid, info) => recordedSources.push({ pid, info }),
      checkAllUpdates: async (opts) => {
        updateCalls.push({ fn: 'checkAllUpdates', opts });
        return { ok: true, checked: true };
      },
      applyHostUpdate: async (opts) => {
        updateCalls.push({ fn: 'applyHostUpdate', opts });
        return { ok: true, applied: true, version: '3.8.0' };
      },
      applyPluginUpdate: async (pluginId, opts) => {
        updateCalls.push({ fn: 'applyPluginUpdate', pluginId, opts });
        return { ok: true, pluginId, version: '2.1.0' };
      },
      bindPluginSource: (pluginId, repoUrl) => {
        updateCalls.push({ fn: 'bindPluginSource', pluginId, repoUrl });
        return { ok: true, pluginId, repoUrl };
      },
      updateTrustedSources: (patch) => {
        updateCalls.push({ fn: 'updateTrustedSources', patch });
        return { ok: true, trustedSources: { trustedOwners: ['jaeseongs95', 'acme'] } };
      },
    };

    const mockBridgeServer = {
      getStatus: ({ includeSecrets } = {}) => ({
        enabled: bridgeConfig.enabled,
        running: bridgeConfig.enabled,
        port: bridgeConfig.port,
        bindHost: bridgeConfig.bindHost,
        publicUrl: bridgeConfig.publicUrl,
        ...(includeSecrets ? { pairingCode: bridgeConfig.pairingCode } : {}),
      }),
      configure: async (patch) => {
        bridgeConfig = { ...bridgeConfig, ...patch };
        return { ok: true, reason: null };
      },
      rotateToken: () => {
        bridgeConfig.pairingCode = 'ag-bridge-v1:rotated';
        return { ok: true, reason: null };
      },
    };

    const svc = createHostAdminService({
      hostVersion: '3.7.2',
      profile: { id: 'test-desktop', forbiddenNetHosts: ['blocked.example.com'] },
      addonsDir,
      pluginsRootDir,
      hostPrefsPath,
      remotePrefsPath,
      pathEnv: '',
      updateManager: mockUpdateManager,
      remoteBridgeServer: mockBridgeServer,
      onPolicyOrAddonsChanged: async () => {
        notifyCount += 1;
      },
      writeClipboardText: (txt) => {
        if (clipboardThrows) throw new Error('CLIP_FAIL');
        clipboardText = txt;
      },
      runBuildRemote: () => {
        buildCalls += 1;
        return new Promise((resolve) => {
          releaseBuild = resolve;
        });
      },
      githubInstaller: (args) =>
        new Promise((resolve, reject) => {
          releaseGh = { resolve, reject, args };
        }),
    });

    // 1. Host locale + net approvals persistence & validation
    assert.equal(svc.setHostLocale('bad!').reason, 'ERR_INVALID_HOST_LOCALE');
    assert.equal(svc.setHostLocale('ko-KR').hostLocale, 'ko');
    assert.equal(svc.getHostLocale(), 'ko');

    assert.equal(svc.setPluginNetApprovals('../bad', {}).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.deepEqual(svc.getPluginNetApprovals('../bad'), { approvedHttpsHosts: [], loopbackPorts: [] });

    const netSet = svc.setPluginNetApprovals('my-plugin', {
      approvedHttpsHosts: [
        'https://api.example.com/v1',
        'https://user:pass@bad.example.com',
        'https://nonstd.example.com:8443',
        'http://insecure.example.com',
        'blocked.example.com',
        'clean.example.org',
      ],
      loopbackPorts: [80, 18080, 18080, 70000, 19090],
    });
    assert.equal(netSet.ok, true);
    assert.deepEqual(netSet.approvals, {
      approvedHttpsHosts: ['api.example.com', 'clean.example.org'],
      loopbackPorts: [18080, 19090],
    });
    assert.deepEqual(svc.getPluginNetApprovals('my-plugin'), netSet.approvals);
    // Changing locale preserves netApprovals
    assert.equal(svc.setHostLocale('en').ok, true);
    assert.deepEqual(svc.getPluginNetApprovals('my-plugin'), netSet.approvals);
    // Clearing approvals removes entry
    assert.equal(svc.setPluginNetApprovals('my-plugin', { approvedHttpsHosts: [], loopbackPorts: [] }).ok, true);
    assert.deepEqual(svc.getPluginNetApprovals('my-plugin'), { approvedHttpsHosts: [], loopbackPorts: [] });

    // 2. Remote bridge configure / rotate / copyPairingCode
    const cfgRes = await svc.configureRemoteBridge({ enabled: true, port: 19400 });
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.remoteBridge.enabled, true);
    assert.equal(cfgRes.remoteBridge.pairingCode, undefined);

    const rotRes = svc.rotateRemoteBridgeToken();
    assert.equal(rotRes.ok, true);

    assert.equal(svc.copyRemotePairingCode().ok, true);
    assert.equal(clipboardText, 'ag-bridge-v1:rotated');

    clipboardThrows = true;
    assert.equal(svc.copyRemotePairingCode().reason, 'ERR_CLIPBOARD_WRITE_FAILED');
    clipboardThrows = false;

    bridgeConfig.pairingCode = '';
    assert.equal(svc.copyRemotePairingCode().reason, 'ERR_REMOTE_PAIRING_CODE_UNAVAILABLE');

    // Unavailable bridge/clipboard/CLI service
    const bareSvc = createHostAdminService({ pathEnv: '' });
    assert.equal((await bareSvc.configureRemoteBridge({})).reason, 'ERR_REMOTE_BRIDGE_UNAVAILABLE');
    assert.equal(bareSvc.rotateRemoteBridgeToken().reason, 'ERR_REMOTE_BRIDGE_UNAVAILABLE');
    assert.equal(bareSvc.copyRemotePairingCode().reason, 'ERR_REMOTE_BRIDGE_UNAVAILABLE');
    assert.equal((await bareSvc.rebuildRemoteBundle()).reason, 'ERR_HOST_CLI_NOT_FOUND');

    const noClipSvc = createHostAdminService({ remoteBridgeServer: mockBridgeServer });
    assert.equal(noClipSvc.copyRemotePairingCode().reason, 'ERR_CLIPBOARD_UNAVAILABLE');

    // 3. rebuildRemoteBundle concurrent dedupe & error handling
    const pBuild1 = svc.rebuildRemoteBundle();
    const pBuild2 = svc.rebuildRemoteBundle();
    assert.equal(buildCalls, 1, 'Concurrent rebuildRemoteBundle calls must share in-flight promise');
    releaseBuild({ ok: true });
    const [b1, b2] = await Promise.all([pBuild1, pBuild2]);
    assert.equal(b1.ok, true);
    assert.equal(b2.ok, true);

    const errBuildSvc = createHostAdminService({
      runBuildRemote: async () => ({ ok: false, reason: 'ERR_SYNTH_FAIL' }),
    });
    assert.equal((await errBuildSvc.rebuildRemoteBundle()).reason, 'ERR_BUILD_REMOTE_FAILED');
    const throwBuildSvc = createHostAdminService({
      runBuildRemote: async () => {
        throw new Error('BUILD_THREW');
      },
    });
    assert.equal((await throwBuildSvc.rebuildRemoteBundle()).reason, 'ERR_BUILD_REMOTE_FAILED');

    // 4. installAddonFromGitHub busy guard, restricted notify, trusted no-auto-notify, throw path
    const pGh1 = svc.installAddonFromGitHub('acme/restricted-addon', { ref: 'v1.0.0' });
    const pGhBusy = await svc.installAddonFromGitHub('acme/other');
    assert.equal(pGhBusy.ok, false);
    assert.equal(pGhBusy.reason, 'ERR_GITHUB_INSTALL_BUSY');
    assert.equal(releaseGh.args.ref, 'v1.0.0');
    releaseGh.resolve({ ok: true, pluginId: 'restricted-addon', trustLevel: 'restricted' });
    const gh1 = await pGh1;
    assert.equal(gh1.ok, true);
    assert.equal(notifyCount, 1);
    assert.equal(recordedSources[0].pid, 'restricted-addon');

    const pGhTrusted = svc.installAddonFromGitHub('acme/trusted-addon');
    releaseGh.resolve({ ok: true, pluginId: 'trusted-addon', trustLevel: 'trusted' });
    assert.equal((await pGhTrusted).ok, true);
    assert.equal(notifyCount, 1, 'Trusted GitHub install must NOT auto-activate before trust approval');

    const pGhErr = svc.installAddonFromGitHub('acme/boom');
    releaseGh.reject(new Error('GH_NETWORK_CRASH'));
    const ghErrRes = await pGhErr;
    assert.equal(ghErrRes.ok, false);
    assert.equal(ghErrRes.reason, 'ERR_GITHUB_INSTALL_FAILED');

    // 5. Update manager delegation
    assert.equal((await svc.checkUpdates({ target: 'all' })).ok, true);
    assert.equal((await svc.applyHostUpdate({ ref: 'v3.8.0' })).applied, true);
    assert.equal((await svc.applyPluginUpdate('p1', { ref: 'v2.1.0' })).version, '2.1.0');
    assert.equal(svc.bindPluginUpdateSource('p1', 'acme/p1').ok, true);
    assert.equal(svc.updateTrustedSources({ addOwner: 'acme' }).ok, true);
    assert.deepEqual(
      updateCalls.map((c) => c.fn),
      ['checkAllUpdates', 'applyHostUpdate', 'applyPluginUpdate', 'bindPluginSource', 'updateTrustedSources']
    );
  } finally {
    rmSafe(root);
  }
}));

// ============================================================================
// 2. preload-bridge.js: Complete Guards & Every Exposed IPC Method
// ============================================================================

test('TC-V372-PRELOAD-01: preload-bridge.js enforces all guards and forwards every hostAdmin, update, storage, clipboard, external, secrets, config, and net IPC method', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0073', async () => {
  const preloadPath = require.resolve('../../src/runtime/preload/preload-bridge.js');
  const origLoad = Module._load;
  const origIsMainFrame = Object.getOwnPropertyDescriptor(process, 'isMainFrame');
  const origContextIsolated = Object.getOwnPropertyDescriptor(process, 'contextIsolated');

  function loadPreload({
    isMainFrame = true,
    contextIsolated = true,
    verifyDecision = { ok: true, worldId: 998 },
    verifyThrows = false,
    exposeThrows = false,
    claimRes = { ok: true, docGenId: 55 },
    sendThrows = false,
  } = {}) {
    const exposed = [];
    const invoked = [];
    const sent = [];
    const fakeElectron = {
      contextBridge: {
        exposeInIsolatedWorld(worldId, name, api) {
          if (exposeThrows) throw new Error('EXPOSE_FAIL');
          exposed.push({ worldId, name, api });
        },
      },
      ipcRenderer: {
        sendSync(channel, arg) {
          if (channel === IPC_CHANNELS.VERIFY_FRAME) {
            if (verifyThrows) throw new Error('VERIFY_FAIL');
            return verifyDecision;
          }
          if (channel === IPC_CHANNELS.CLAIM_NONCE) {
            return typeof claimRes === 'function' ? claimRes(arg) : claimRes;
          }
          return null;
        },
        invoke(channel, payload) {
          invoked.push({ channel, payload });
          return Promise.resolve({ ok: true, channel, payload });
        },
        send(channel, payload) {
          if (sendThrows) throw new Error('SEND_FAIL');
          sent.push({ channel, payload });
        },
      },
    };
    Object.defineProperty(process, 'isMainFrame', { value: isMainFrame, configurable: true, writable: true });
    Object.defineProperty(process, 'contextIsolated', { value: contextIsolated, configurable: true, writable: true });
    delete require.cache[preloadPath];
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === 'electron') return fakeElectron;
      return origLoad.call(this, request, parent, isMain);
    };
    try {
      require(preloadPath);
    } finally {
      Module._load = origLoad;
      delete require.cache[preloadPath];
    }
    return { exposed, invoked, sent };
  }

  try {
    // Frame & isolation & exposure fail-closed guards
    assert.equal(loadPreload({ isMainFrame: false }).exposed.length, 0);
    assert.equal(loadPreload({ contextIsolated: false }).exposed.length, 0);
    assert.equal(loadPreload({ verifyThrows: true }).exposed.length, 0);
    assert.equal(loadPreload({ verifyDecision: { ok: false } }).exposed.length, 0);
    assert.equal(loadPreload({ exposeThrows: true }).exposed.length, 0);
    assert.equal(loadPreload({ verifyDecision: { ok: true, worldId: 999 } }).exposed[0].worldId, 998);
    assert.equal(loadPreload({ verifyDecision: { ok: true, worldId: 996 } }).exposed[0].worldId, 996);

    // Claim nonce rejections & single-claim freeze
    let attempt = 0;
    const run = loadPreload({
      claimRes: () => {
        attempt += 1;
        if (attempt === 1) return { ok: false, reason: 'ERR_NONCE_EXPIRED' };
        if (attempt === 2) return { ok: false };
        return { ok: true, docGenId: 88 };
      },
    });
    const bootstrap = run.exposed[0].api;
    assert.throws(() => bootstrap.claim('short'), /ERR_INVALID_CLAIM_NONCE/);
    assert.throws(() => bootstrap.claim(null), /ERR_INVALID_CLAIM_NONCE/);
    assert.throws(() => bootstrap.claim('0123456789abcdef0123'), /ERR_NONCE_EXPIRED/);
    assert.throws(() => bootstrap.claim('0123456789abcdef0123'), /ERR_CLAIM_NONCE_REJECTED/);

    const bridge = bootstrap.claim('0123456789abcdef0123');
    assert.equal(Object.isFrozen(bridge), true);
    assert.equal(bridge.docGenId, 88);
    assert.throws(() => bootstrap.claim('0123456789abcdef0123'), /ERR_BRIDGE_ALREADY_CLAIMED/);

    // Invoke EVERY exposed method with both full and default/omitted options
    await bridge.setPortalClaim('claim-1', 1);
    await bridge.saveSettings('p1', '{"a":1}');
    await bridge.saveSettings('p1', 42);
    await bridge.readConfigScope('p1', 'mcp');
    await bridge.writeConfigScope('p1', 'mcp', '{"k":1}', { expectedSha256: 'sha1' });
    await bridge.writeConfigScope('p1', 'mcp', null, null);
    await bridge.refreshConfigScope('p1', 'mcp');
    await bridge.invokeConfigAction('p1', 'mcp', 'ping', { x: 1 });
    await bridge.invokeConfigAction('p1', 'mcp', 'ping', null);
    await bridge.listConfigBackups('p1', 'mcp');
    await bridge.restoreConfigBackup('p1', 'mcp', { backupFileName: 'b1.json', expectedSha256: 'sha2' });
    await bridge.restoreConfigBackup('p1', 'mcp', null);

    await bridge.getHostAdminState();
    await bridge.setRemoteAddonPreference('p1', true);
    await bridge.setHostLocale('ko');
    await bridge.configureRemoteBridge({ enabled: true, port: 19384 });
    await bridge.configureRemoteBridge(null);
    await bridge.rotateRemoteBridgeToken();
    await bridge.copyRemotePairingCode();
    await bridge.rebuildRemoteBundle();

    const renSha = 'a'.repeat(64);
    const mhSha = 'b'.repeat(64);
    await bridge.approveAddonTrust('p-mh', { expectedRendererBundleSha256: renSha, expectedMainHookBundleSha256: mhSha });
    await bridge.approveAddonTrust('p-mh', null);
    await bridge.revokeAddonTrust('p-mh');
    await bridge.installAddonFromGitHub('https://github.com/acme/repo', { ref: 'v1.2.3' });
    await bridge.installAddonFromGitHub('https://github.com/acme/repo', null);

    await bridge.checkHostUpdates({ target: 'plugin', pluginId: 'p1' });
    await bridge.checkHostUpdates(null);
    await bridge.applyHostUpdate({ ref: 'v3.8.0' });
    await bridge.applyHostUpdate(null);
    await bridge.applyPluginUpdate('p1', { ref: 'v2.0.0' });
    await bridge.applyPluginUpdate('p1', null);
    await bridge.bindPluginUpdateSource('p1', 'acme/p1');
    await bridge.updateTrustedSources({ addOwner: 'acme' });
    await bridge.updateTrustedSources(null);
    await bridge.getPluginUpdateStatus('p1');
    await bridge.checkPluginUpdate('p1');
    await bridge.requestPluginUpdate('p1');

    await bridge.netFetch('p1', 'https://api.example.com', {
      method: 'POST',
      headers: { 'x-a': '1' },
      body: 'payload',
      timeoutMs: 4000,
      requestId: 'req-1',
      secretHeaders: { Authorization: { secretKey: 'tok' } },
    });
    await bridge.netFetch('p1', 'https://api.example.com', null);
    await bridge.abortNetFetch('req-1');
    await bridge.writeClipboardText('copy-me');
    await bridge.writeClipboardText(12345);
    await bridge.openExternal('https://github.com/jaeseongs95/extenra');

    await bridge.secretsSet('p1', 'apiKey', 'secret-val');
    await bridge.secretsSet('p1', 'apiKey', null);
    await bridge.secretsGet('p1', 'apiKey');
    await bridge.secretsHas('p1', 'apiKey');
    await bridge.secretsDelete('p1', 'apiKey');
    await bridge.secretsList('p1');
    await bridge.readPluginStorage('p1');
    await bridge.writePluginStorage('p1', '{"v":1}');
    await bridge.writePluginStorage('p1', null);
    bridge.reportError('p1', 'err-detail');
    await bridge.ping();

    // Verify critical channel + payload contracts
    const byChannel = (ch) => run.invoked.filter((e) => e.channel === ch).map((e) => e.payload);

    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_APPROVE_ADDON), [
      { docGenId: 88, pluginId: 'p-mh', expectedRendererBundleSha256: renSha, expectedMainHookBundleSha256: mhSha },
      { docGenId: 88, pluginId: 'p-mh' },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_REVOKE_ADDON), [{ docGenId: 88, pluginId: 'p-mh' }]);
    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_INSTALL_GITHUB), [
      { docGenId: 88, repoUrl: 'https://github.com/acme/repo', ref: 'v1.2.3' },
      { docGenId: 88, repoUrl: 'https://github.com/acme/repo' },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_COPY_REMOTE_PAIRING_CODE), [{ docGenId: 88 }]);
    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_CHECK_UPDATES), [
      { docGenId: 88, target: 'plugin', pluginId: 'p1' },
      { docGenId: 88 },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_APPLY_HOST_UPDATE), [
      { docGenId: 88, ref: 'v3.8.0' },
      { docGenId: 88 },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_APPLY_PLUGIN_UPDATE), [
      { docGenId: 88, pluginId: 'p1', ref: 'v2.0.0' },
      { docGenId: 88, pluginId: 'p1' },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_BIND_PLUGIN_SOURCE), [
      { docGenId: 88, pluginId: 'p1', repoUrl: 'acme/p1' },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.HOST_ADMIN_UPDATE_TRUSTED_SOURCES), [
      { docGenId: 88, patch: { addOwner: 'acme' } },
      { docGenId: 88, patch: {} },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.PLUGIN_UPDATES_STATUS), [{ docGenId: 88, pluginId: 'p1' }]);
    assert.deepEqual(byChannel(IPC_CHANNELS.PLUGIN_UPDATES_CHECK), [{ docGenId: 88, pluginId: 'p1' }]);
    assert.deepEqual(byChannel(IPC_CHANNELS.PLUGIN_UPDATES_REQUEST), [{ docGenId: 88, pluginId: 'p1' }]);
    assert.deepEqual(byChannel(IPC_CHANNELS.STORAGE_READ), [{ docGenId: 88, pluginId: 'p1' }]);
    assert.deepEqual(byChannel(IPC_CHANNELS.STORAGE_WRITE), [
      { docGenId: 88, pluginId: 'p1', rawJson: '{"v":1}' },
      { docGenId: 88, pluginId: 'p1', rawJson: '' },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.CLIPBOARD_WRITE), [
      { docGenId: 88, text: 'copy-me' },
      { docGenId: 88, text: '12345' },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.OPEN_EXTERNAL), [
      { docGenId: 88, url: 'https://github.com/jaeseongs95/extenra' },
    ]);
    assert.deepEqual(byChannel(IPC_CHANNELS.NET_FETCH_ABORT), [{ docGenId: 88, requestId: 'req-1' }]);
    assert.deepEqual(byChannel(IPC_CHANNELS.CONFIG_LIST_BACKUPS), [{ docGenId: 88, pluginId: 'p1', scopeId: 'mcp' }]);
    assert.deepEqual(byChannel(IPC_CHANNELS.CONFIG_RESTORE_BACKUP), [
      { docGenId: 88, pluginId: 'p1', scopeId: 'mcp', backupFileName: 'b1.json', expectedSha256: 'sha2' },
      { docGenId: 88, pluginId: 'p1', scopeId: 'mcp' },
    ]);
    assert.deepEqual(run.sent, [
      { channel: IPC_CHANNELS.REPORT_ERROR, payload: { docGenId: 88, pluginId: 'p1', detail: 'err-detail' } },
    ]);

    // reportError does not throw when ipcRenderer.send fails
    const errSendRun = loadPreload({ sendThrows: true });
    const errBridge = errSendRun.exposed[0].api.claim('0123456789abcdef0123');
    assert.doesNotThrow(() => errBridge.reportError('p1', 'x'));
  } finally {
    if (origIsMainFrame) Object.defineProperty(process, 'isMainFrame', origIsMainFrame);
    else delete process.isMainFrame;
    if (origContextIsolated) Object.defineProperty(process, 'contextIsolated', origContextIsolated);
    else delete process.contextIsolated;
  }
}));

// ============================================================================
// 3. init-main.js: ALL HOST_ADMIN_*, UPDATE_*, CONFIG_*, STORAGE_*, SECRETS_*, etc. IPC Handlers
// ============================================================================

test('TC-V372-INIT-01: init-main.js HOST_ADMIN_* and PLUGIN_UPDATES_* IPC handlers enforce origin/payload checks, requireExpectedHashes: true, and forward expectedMainHookBundleSha256', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0074', async () => {
  const root = makeTmpDir('extenra-v372-init1-');
  const prevGlobalInit = globalThis[MAIN_INIT_SYMBOL];
  delete globalThis[MAIN_INIT_SYMBOL];

  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    const settingsDataDir = path.join(root, 'host-data');
    const trustPolicyPath = path.join(settingsDataDir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    fs.mkdirSync(settingsDataDir, { recursive: true });

    // Create a restricted active plugin (so PLUGIN_UPDATES_* and STORAGE_* bind it in rendererInjector)
    const activeDir = path.join(pluginsRootDir, 'active-ui');
    fs.mkdirSync(path.join(activeDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(activeDir, 'src', 'index.js'), 'module.exports = function () { globalThis.__activeUi = 1; };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'active-ui.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'active-ui',
        displayName: 'Active UI',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
        permissions: { storage: { maxBytes: 4096 } },
        update: { github: 'acme/active-ui' },
      }),
      'utf8'
    );

    // Create a trusted plugin with BOTH rendererBundle and mainHookScript
    const mhDir = path.join(pluginsRootDir, 'mh-ipc');
    fs.mkdirSync(path.join(mhDir, 'src'), { recursive: true });
    const mhRendererSrc = 'module.exports = function () { globalThis.__mhIpc = 1; };\n';
    fs.writeFileSync(path.join(mhDir, 'src', 'index.js'), mhRendererSrc, 'utf8');
    fs.writeFileSync(path.join(mhDir, 'main-hook.js'), 'module.exports = { register() {} };\n', 'utf8');
    const mhBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    fs.writeFileSync(
      path.join(addonsDir, 'mh-ipc.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'mh-ipc',
        displayName: 'MH IPC',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererBundle: mhBundleSpec, mainHookScript: 'main-hook.js' },
      }),
      'utf8'
    );
    const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const mhRendererBundleSha = snapshotRendererBundleInMemory(mhDir, mhBundleSpec, { mainHookScript: 'main-hook.js' }).bundleSha256;
    const mhBundleSha = snapshotPluginBundleInMemory(mhDir).bundleSha256;

    const ipcOn = new Map();
    const ipcHandle = new Map();
    const app = new EventEmitter();
    app.isReady = () => true;
    app.whenReady = () => Promise.resolve();
    const defaultSession = {
      registerPreloadScript() {},
      getPreloadScripts: () => [],
      setPreloads() {},
      getPreloads: () => [],
    };
    const openedUrls = [];
    const copiedTexts = [];

    const ctrl = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir,
        settingsDataDir,
        trustPolicyPath,
        hostVersion: '3.7.2',
        kernelBundleSource: '/* test kernel */',
        profile: { id: 'test-host', supportedCapabilities: ['renderer', 'mainHook'] },
      },
      {
        app,
        session: { defaultSession },
        ipcMain: {
          on: (ch, fn) => ipcOn.set(ch, fn),
          handle: (ch, fn) => ipcHandle.set(ch, fn),
          removeHandler: (ch) => ipcHandle.delete(ch),
        },
        electron: {
          shell: { openExternal: async (u) => openedUrls.push(u) },
          clipboard: { writeText: (t) => copiedTexts.push(t) },
        },
        disableUpdateScheduler: true,
        fetchJson: async () => ({ ok: false, status: 404, reason: 'ERR_NOT_FOUND' }),
        githubInstaller: async ({ repoUrl, ref }) => ({
          ok: true,
          pluginId: 'gh-installed',
          trustLevel: 'restricted',
          repoUrl,
          ref,
        }),
        runBuildRemote: async () => ({ ok: true }),
      }
    );

    ctrl.start();

    const wc = new EventEmitter();
    wc.id = 101;
    wc.session = defaultSession;
    wc.isDestroyed = () => false;
    wc.getURL = () => 'http://127.0.0.1:4300/';
    wc.mainFrame = { url: 'http://127.0.0.1:4300/', origin: 'http://127.0.0.1:4300', parent: null, detached: false };
    let capturedNonce = null;
    const executedCodes = [];
    wc.executeJavaScriptInIsolatedWorld = async (_wId, scripts) => {
      const code = scripts[0].code;
      executedCodes.push(code);
      const m = code.match(/"claimNonce":"([^"]+)"/);
      if (m) capturedNonce = m[1];
      if (code.includes('stagePluginHandle')) return { ok: true, runNonce: 'rn-active-1' };
      if (code.includes('runStagedPlugin')) return { ok: true };
      return { ok: true, hasBridge: true };
    };
    app.emit('web-contents-created', {}, wc);
    wc.emit('dom-ready');
    await waitForCondition(() => Boolean(capturedNonce), 'claimNonce on dom-ready');
    assert.ok(capturedNonce, 'Renderer injector must issue a claimNonce on dom-ready');

    const ev = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
    ipcOn.get(IPC_CHANNELS.CLAIM_NONCE)(ev, capturedNonce);
    assert.equal(ev.returnValue.ok, true);
    const docGenId = ev.returnValue.docGenId;

    // 1. Unauthorized / invalid payload rejections across ALL HOST_ADMIN_* & PLUGIN_UPDATES_* handlers
    const channelsWithPayloadGuard = [
      IPC_CHANNELS.HOST_ADMIN_SET_REMOTE_PREF,
      IPC_CHANNELS.HOST_ADMIN_SET_HOST_LOCALE,
      IPC_CHANNELS.HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE,
      IPC_CHANNELS.HOST_ADMIN_APPROVE_ADDON,
      IPC_CHANNELS.HOST_ADMIN_REVOKE_ADDON,
      IPC_CHANNELS.HOST_ADMIN_INSTALL_GITHUB,
      IPC_CHANNELS.HOST_ADMIN_CHECK_UPDATES,
      IPC_CHANNELS.HOST_ADMIN_APPLY_HOST_UPDATE,
      IPC_CHANNELS.HOST_ADMIN_APPLY_PLUGIN_UPDATE,
      IPC_CHANNELS.HOST_ADMIN_BIND_PLUGIN_SOURCE,
      IPC_CHANNELS.HOST_ADMIN_UPDATE_TRUSTED_SOURCES,
      IPC_CHANNELS.PLUGIN_UPDATES_STATUS,
      IPC_CHANNELS.PLUGIN_UPDATES_CHECK,
      IPC_CHANNELS.PLUGIN_UPDATES_REQUEST,
    ];
    for (const ch of channelsWithPayloadGuard) {
      const h = ipcHandle.get(ch);
      assert.equal(typeof h, 'function', `Handler must be registered for ${ch}`);
      assert.equal((await h(ev, null)).reason, 'ERR_INVALID_PAYLOAD', `${ch} must reject null payload`);
      assert.equal((await h(ev, { docGenId: 999999 })).ok, false, `${ch} must reject mismatched docGenId`);
    }
    for (const ch of [
      IPC_CHANNELS.HOST_ADMIN_STATE,
      IPC_CHANNELS.HOST_ADMIN_ROTATE_REMOTE_TOKEN,
      IPC_CHANNELS.HOST_ADMIN_COPY_REMOTE_PAIRING_CODE,
      IPC_CHANNELS.HOST_ADMIN_REBUILD_REMOTE_BUNDLE,
    ]) {
      const h = ipcHandle.get(ch);
      assert.equal((await h(ev, { docGenId: 999999 })).ok, false, `${ch} must reject mismatched docGenId`);
    }

    // 2. HOST_ADMIN_APPROVE_ADDON MUST force requireExpectedHashes: true and forward expectedMainHookBundleSha256!
    const approveHandler = ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_APPROVE_ADDON);
    const missingBoth = await approveHandler(ev, { docGenId, pluginId: 'mh-ipc' });
    assert.equal(missingBoth.ok, false);
    assert.equal(missingBoth.reason, 'ERR_TRUST_RENDERER_SHA_REQUIRED');

    const missingMh = await approveHandler(ev, {
      docGenId,
      pluginId: 'mh-ipc',
      expectedRendererBundleSha256: mhRendererBundleSha,
    });
    assert.equal(missingMh.ok, false);
    assert.equal(missingMh.reason, 'ERR_TRUST_MAIN_HOOK_SHA_REQUIRED');

    const wrongMh = await approveHandler(ev, {
      docGenId,
      pluginId: 'mh-ipc',
      expectedRendererBundleSha256: mhRendererBundleSha,
      expectedMainHookBundleSha256: '0'.repeat(64),
    });
    assert.equal(wrongMh.ok, false);
    assert.equal(wrongMh.reason, 'ERR_TRUST_MAIN_HOOK_SHA_CHANGED');

    const okApprove = await approveHandler(ev, {
      docGenId,
      pluginId: 'mh-ipc',
      expectedRendererBundleSha256: mhRendererBundleSha,
      expectedMainHookBundleSha256: mhBundleSha,
    });
    assert.equal(okApprove.ok, true);
    assert.equal(okApprove.record.mainHookBundleSha256, mhBundleSha);

    // 3. HOST_ADMIN_REVOKE_ADDON, STATE, SET_REMOTE_PREF, SET_HOST_LOCALE, REMOTE_BRIDGE, COPY_PAIRING, REBUILD, INSTALL_GITHUB
    assert.equal((await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_REVOKE_ADDON)(ev, { docGenId, pluginId: 'mh-ipc' })).revoked, true);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_STATE)(ev, { docGenId })).ok, true);
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_SET_REMOTE_PREF)(ev, { docGenId, pluginId: 'active-ui', enabled: false })).ok,
      true
    );
    const locRes = await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_SET_HOST_LOCALE)(ev, { docGenId, locale: 'ko' });
    assert.equal(locRes.ok, true);
    assert.equal(locRes.hostLocale, 'ko');

    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE)(ev, { docGenId, patch: { enabled: false } })).ok,
      true
    );
    assert.equal((await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_ROTATE_REMOTE_TOKEN)(ev, { docGenId })).ok, true);
    const copyPairRes = await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_COPY_REMOTE_PAIRING_CODE)(ev, { docGenId });
    assert.equal(copyPairRes.ok, true);
    assert.ok(copiedTexts.length > 0);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_REBUILD_REMOTE_BUNDLE)(ev, { docGenId })).ok, true);
    const ghRes = await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_INSTALL_GITHUB)(ev, {
      docGenId,
      repoUrl: 'https://github.com/acme/demo',
      ref: 'v1.0.0',
    });
    assert.equal(ghRes.ok, true);
    assert.equal(ghRes.ref, 'v1.0.0');

    // 4. HOST_ADMIN update handlers: CHECK_UPDATES, APPLY_HOST_UPDATE, APPLY_PLUGIN_UPDATE, BIND_PLUGIN_SOURCE, UPDATE_TRUSTED_SOURCES
    const tsRes = await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_UPDATE_TRUSTED_SOURCES)(ev, {
      docGenId,
      patch: { addOwner: 'acme' },
    });
    assert.equal(tsRes.ok, true);
    assert.ok(tsRes.policy.trustedOwners.includes('acme'));
    assert.ok(tsRes.state.updates.trustedSources.trustedOwners.includes('acme'));

    const bindRes = await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_BIND_PLUGIN_SOURCE)(ev, {
      docGenId,
      pluginId: 'active-ui',
      repoUrl: 'acme/active-ui',
    });
    assert.equal(bindRes.ok, true);

    const chkRes = await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_CHECK_UPDATES)(ev, {
      docGenId,
      target: 'plugin',
      pluginId: 'active-ui',
    });
    assert.equal(chkRes.ok, true);
    assert.ok(chkRes.state && chkRes.state.updates);

    const applyHostRes = await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_APPLY_HOST_UPDATE)(ev, {
      docGenId,
      ref: 'v3.9.0',
    });
    assert.equal(applyHostRes.ok, false); // fetchJson returns 404

    const applyPlugRes = await ipcHandle.get(IPC_CHANNELS.HOST_ADMIN_APPLY_PLUGIN_UPDATE)(ev, {
      docGenId,
      pluginId: 'active-ui',
      ref: 'v1.1.0',
    });
    assert.equal(applyPlugRes.ok, false); // fetchJson returns 404

    // 5. PLUGIN_UPDATES_* handlers: unbound plugin rejected; active bound plugin forwarded
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.PLUGIN_UPDATES_STATUS)(ev, { docGenId, pluginId: 'not-active' })).reason,
      'ERR_PLUGIN_UPDATES_NOT_BOUND'
    );
    const pUpdStatus = await ipcHandle.get(IPC_CHANNELS.PLUGIN_UPDATES_STATUS)(ev, {
      docGenId,
      pluginId: 'active-ui',
    });
    assert.equal(pUpdStatus.ok, true);
    assert.equal(pUpdStatus.pluginId, 'active-ui');

    const pUpdCheck = await ipcHandle.get(IPC_CHANNELS.PLUGIN_UPDATES_CHECK)(ev, {
      docGenId,
      pluginId: 'active-ui',
    });
    assert.equal(pUpdCheck.ok, true);
    assert.equal(pUpdCheck.pluginId, 'active-ui');

    const pUpdReq = await ipcHandle.get(IPC_CHANNELS.PLUGIN_UPDATES_REQUEST)(ev, {
      docGenId,
      pluginId: 'active-ui',
    });
    assert.equal(pUpdReq.ok, false);
    assert.equal(pUpdReq.applied, false);
    assert.equal(typeof pUpdReq.diagnostic.code, 'string');

    // 6. STORAGE_READ & STORAGE_WRITE (bound vs unbound)
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.STORAGE_READ)(ev, null)).reason,
      'ERR_INVALID_PAYLOAD'
    );
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.STORAGE_READ)(ev, { docGenId: 999999, pluginId: 'active-ui' })).ok,
      false
    );
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.STORAGE_READ)(ev, { docGenId, pluginId: 'unbound' })).reason,
      'ERR_STORAGE_PLUGIN_NOT_BOUND'
    );
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.STORAGE_WRITE)(ev, null)).reason,
      'ERR_INVALID_PAYLOAD'
    );
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.STORAGE_WRITE)(ev, { docGenId: 999999, pluginId: 'active-ui' })).ok,
      false
    );
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.STORAGE_WRITE)(ev, { docGenId, pluginId: 'unbound', rawJson: '{}' })).reason,
      'ERR_STORAGE_PLUGIN_NOT_BOUND'
    );
    const writeSt = await ipcHandle.get(IPC_CHANNELS.STORAGE_WRITE)(ev, {
      docGenId,
      pluginId: 'active-ui',
      rawJson: JSON.stringify({ counter: { v: 7, exp: null } }),
    });
    assert.equal(writeSt.ok, true);
    const readSt = await ipcHandle.get(IPC_CHANNELS.STORAGE_READ)(ev, { docGenId, pluginId: 'active-ui' });
    assert.equal(readSt.ok, true);
    assert.equal(Object.getPrototypeOf(readSt.data), null);
    assert.deepEqual({ ...readSt.data }, { counter: { v: 7, exp: null } });

    // 7. CLIPBOARD_WRITE, OPEN_EXTERNAL, NET_FETCH_ABORT, CONFIG_REFRESH/ACTION/LIST_BACKUPS/RESTORE_BACKUP, PING, REPORT_ERROR
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CLIPBOARD_WRITE)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CLIPBOARD_WRITE)(ev, { docGenId, text: 123 })).reason, 'ERR_INVALID_CLIPBOARD_TEXT');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CLIPBOARD_WRITE)(ev, { docGenId, text: 'hello-clip' })).ok, true);
    assert.equal(copiedTexts.length, 2);
    assert.ok(copiedTexts[0].startsWith('ag-bridge-v1:'), 'HOST_ADMIN_COPY_REMOTE_PAIRING_CODE must copy real pairing code');
    assert.equal(copiedTexts[1], 'hello-clip');

    assert.equal((await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, { docGenId, url: 'not-a-url' })).reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, { docGenId, url: 'http://example.com' })).reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, { docGenId, url: 'https://user:pass@example.com' })).reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, { docGenId, url: 'https://github.com/jaeseongs95/extenra' })).ok, true);
    assert.deepEqual(openedUrls, ['https://github.com/jaeseongs95/extenra']);

    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH_ABORT)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH_ABORT)(ev, { docGenId, requestId: '' })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH_ABORT)(ev, { docGenId, requestId: 'missing-req' })).reason, 'ERR_INVALID_PAYLOAD');
    const unboundAbortRes = await ipcHandle.get(IPC_CHANNELS.NET_FETCH_ABORT)(ev, {
      docGenId,
      pluginId: 'active-ui',
      requestId: 'missing-req',
    });
    assert.equal(unboundAbortRes.ok, false);
    assert.equal(unboundAbortRes.aborted, false);
    assert.equal(unboundAbortRes.reason, 'ERR_NET_NOT_DECLARED');

    for (const ch of [
      IPC_CHANNELS.CONFIG_REFRESH,
      IPC_CHANNELS.CONFIG_ACTION,
      IPC_CHANNELS.CONFIG_LIST_BACKUPS,
      IPC_CHANNELS.CONFIG_RESTORE_BACKUP,
    ]) {
      assert.equal((await ipcHandle.get(ch)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
      assert.equal((await ipcHandle.get(ch)(ev, { docGenId: 999999, scopeId: 's1' })).ok, false);
      assert.equal((await ipcHandle.get(ch)(ev, { docGenId, pluginId: '', scopeId: '' })).reason, 'ERR_INVALID_PAYLOAD');
      assert.equal((await ipcHandle.get(ch)(ev, { docGenId, pluginId: 'active-ui', scopeId: 's1' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    }

    assert.equal((await ipcHandle.get(IPC_CHANNELS.PING)(ev, { docGenId: 999999 })).ok, false);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.PING)(ev, { docGenId })).docGenId, docGenId);

    // Remaining IPC handlers: PORTAL_CLAIM, SAVE_SETTINGS, CONFIG_READ/WRITE, NET_FETCH, SECRETS_*, VERIFY_FRAME/CLAIM_NONCE errors
    assert.equal((await ipcHandle.get(IPC_CHANNELS.PORTAL_CLAIM)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.PORTAL_CLAIM)(ev, { docGenId: 999999 })).ok, false);
    const portalClaimRes = await ipcHandle.get(IPC_CHANNELS.PORTAL_CLAIM)(ev, { docGenId, claimId: 'c1', active: true });
    assert.equal(portalClaimRes.ok, true);

    assert.equal((await ipcHandle.get(IPC_CHANNELS.SAVE_SETTINGS)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SAVE_SETTINGS)(ev, { docGenId: 999999 })).ok, false);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SAVE_SETTINGS)(ev, { docGenId, pluginId: '', rawJson: null })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SAVE_SETTINGS)(ev, { docGenId, pluginId: 'active-ui', rawJson: '{}' })).reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');

    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_READ)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_READ)(ev, { docGenId: 999999, scopeId: 's1' })).ok, false);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_READ)(ev, { docGenId, pluginId: '', scopeId: '' })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_READ)(ev, { docGenId, pluginId: 'active-ui', scopeId: 's1' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');

    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_WRITE)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_WRITE)(ev, { docGenId: 999999 })).ok, false);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_WRITE)(ev, { docGenId, pluginId: '', scopeId: '', rawJson: null })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_WRITE)(ev, { docGenId, pluginId: 'active-ui', scopeId: 's1', rawJson: '{}' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');

    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH)(ev, { docGenId: 999999 })).ok, false);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH)(ev, { docGenId, pluginId: '', url: '' })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH)(ev, { docGenId, pluginId: 'active-ui', url: 'https://example.com' })).reason, 'ERR_NET_NOT_DECLARED');

    for (const ch of [
      IPC_CHANNELS.SECRETS_SET,
      IPC_CHANNELS.SECRETS_GET,
      IPC_CHANNELS.SECRETS_HAS,
      IPC_CHANNELS.SECRETS_DELETE,
      IPC_CHANNELS.SECRETS_LIST,
    ]) {
      assert.equal((await ipcHandle.get(ch)(ev, null)).reason, 'ERR_INVALID_PAYLOAD');
      assert.equal((await ipcHandle.get(ch)(ev, { docGenId: 999999 })).ok, false);
      assert.equal((await ipcHandle.get(ch)(ev, { docGenId, pluginId: 'active-ui', key: 'k', value: 'v' })).reason, 'ERR_SECRETS_NOT_DECLARED');
    }

    const throwEv = {
      get sender() {
        throw new Error('BOOM');
      },
      returnValue: null,
    };
    ipcOn.get(IPC_CHANNELS.VERIFY_FRAME)(throwEv);
    assert.equal(throwEv.returnValue.reason, 'ERR_VERIFY_FRAME_INTERNAL');
    ipcOn.get(IPC_CHANNELS.CLAIM_NONCE)(throwEv, 'bad');
    assert.equal(throwEv.returnValue.reason, 'ERR_CLAIM_NONCE_INTERNAL');
    const verifyOkEv = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
    ipcOn.get(IPC_CHANNELS.VERIFY_FRAME)(verifyOkEv);
    assert.equal(verifyOkEv.returnValue.ok, true);

    ipcOn.get(IPC_CHANNELS.REPORT_ERROR)(ev, null);
    ipcOn.get(IPC_CHANNELS.REPORT_ERROR)(ev, { docGenId: 999999 });
    ipcOn.get(IPC_CHANNELS.REPORT_ERROR)(ev, { docGenId, pluginId: 'active-ui', detail: 'sample-error' });
    assert.ok(ctrl.collectRendererErrors().some((e) => e.detail === 'sample-error'));

    // 8. Controller direct methods & will-quit cleanup
    assert.equal(ctrl.getHostLocale(), 'ko');
    assert.equal(ctrl.setHostLocale('en').ok, true);
    assert.equal(ctrl.getPluginStorageStatus().storageDir !== null, true);
    assert.ok(ctrl.getUpdateStatus());
    app.emit('will-quit');
    await ctrl.dispose();
  } finally {
    if (prevGlobalInit === undefined) delete globalThis[MAIN_INIT_SYMBOL];
    else globalThis[MAIN_INIT_SYMBOL] = prevGlobalInit;
    rmSafe(root);
  }
}));

test('TC-V372-INIT-02: init-main.js clipboard/openExternal unavailable & throw paths, loadRawManifestsFromDir edge cases, and initMain idempotency', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0075', async () => {
  const root = makeTmpDir('extenra-v372-init2-');
  const prevGlobalInit = globalThis[MAIN_INIT_SYMBOL];
  delete globalThis[MAIN_INIT_SYMBOL];

  try {
    // loadRawManifestsFromDir with broken json & subdirectory skipped
    const addonsDir = path.join(root, 'addons.d');
    fs.mkdirSync(path.join(addonsDir, 'nested.json'), { recursive: true });
    fs.writeFileSync(path.join(addonsDir, 'bad.json'), '{broken', 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'ignore.txt'), 'nope', 'utf8');
    const raw = loadRawManifestsFromDir(addonsDir);
    assert.equal(raw.length, 1);
    assert.equal(raw[0].manifest, null);
    assert.ok(raw[0].parseError);

    // Unavailable & throwing clipboard / openExternal handlers via initMain
    const ipcOn = new Map();
    const ipcHandle = new Map();
    const app = new EventEmitter();
    app.isReady = () => true;
    app.whenReady = () => Promise.resolve();
    const defaultSession = {
      registerPreloadScript() {},
      getPreloadScripts: () => [],
      setPreloads() {},
      getPreloads: () => [],
    };
    const ctrl1 = initMain(
      app,
      {
        addonsDir,
        pluginsRootDir: path.join(root, 'plugins'),
        settingsDataDir: path.join(root, 'data'),
        kernelBundleSource: '/* k */',
        profile: { id: 'test-host' },
      },
      {
        electron: {
          session: { defaultSession },
          ipcMain: {
            on: (c, f) => ipcOn.set(c, f),
            handle: (c, f) => ipcHandle.set(c, f),
          },
        },
        disableUpdateScheduler: true,
        writeClipboardText: () => {
          throw new Error('CLIP_ERR');
        },
        openExternalUrl: async () => {
          throw new Error('OPEN_ERR');
        },
      }
    );
    // Second initMain returns identical cached controller
    assert.equal(initMain(app, {}), ctrl1);

    const wc = new EventEmitter();
    wc.id = 202;
    wc.session = defaultSession;
    wc.isDestroyed = () => false;
    wc.getURL = () => 'http://127.0.0.1:4301/';
    wc.mainFrame = { url: 'http://127.0.0.1:4301/', origin: 'http://127.0.0.1:4301', parent: null, detached: false };
    let capturedNonce = null;
    wc.executeJavaScriptInIsolatedWorld = async (_wId, scripts) => {
      const m = scripts[0].code.match(/"claimNonce":"([^"]+)"/);
      if (m) capturedNonce = m[1];
      return { ok: true, hasBridge: true };
    };
    app.emit('web-contents-created', {}, wc);
    wc.emit('dom-ready');
    await waitForCondition(() => Boolean(capturedNonce), 'claimNonce (ctrl1)');
    const ev = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
    ipcOn.get(IPC_CHANNELS.CLAIM_NONCE)(ev, capturedNonce);
    const docGenId = ev.returnValue.docGenId;

    assert.equal((await ipcHandle.get(IPC_CHANNELS.CLIPBOARD_WRITE)(ev, { docGenId, text: 'hi' })).reason, 'ERR_CLIPBOARD_WRITE_FAILED');
    assert.equal(
      (await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, { docGenId, url: 'https://example.com' })).reason,
      'ERR_OPEN_EXTERNAL_FAILED'
    );
    await ctrl1.dispose();

    // Unavailable clipboard & openExternal when neither deps nor electron exposes them
    const ipcOn2 = new Map();
    const ipcHandle2 = new Map();
    const app2 = new EventEmitter();
    app2.isReady = () => true;
    app2.whenReady = () => Promise.resolve();
    const ctrl2 = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: path.join(root, 'plugins'),
        settingsDataDir: path.join(root, 'data2'),
        kernelBundleSource: '/* k */',
        profile: { id: 'test-host' },
      },
      {
        app: app2,
        electron: {
          session: { defaultSession },
          ipcMain: {
            on: (c, f) => ipcOn2.set(c, f),
            handle: (c, f) => ipcHandle2.set(c, f),
          },
        },
        disableUpdateScheduler: true,
      }
    );
    ctrl2.start();
    capturedNonce = null;
    app2.emit('web-contents-created', {}, wc);
    wc.emit('dom-ready');
    await waitForCondition(() => Boolean(capturedNonce), 'claimNonce (ctrl2)');
    const ev2 = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
    ipcOn2.get(IPC_CHANNELS.CLAIM_NONCE)(ev2, capturedNonce);
    const docGenId2 = ev2.returnValue.docGenId;

    assert.equal((await ipcHandle2.get(IPC_CHANNELS.CLIPBOARD_WRITE)(ev2, { docGenId: docGenId2, text: 'hi' })).reason, 'ERR_CLIPBOARD_UNAVAILABLE');
    assert.equal(
      (await ipcHandle2.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev2, { docGenId: docGenId2, url: 'https://example.com' })).reason,
      'ERR_OPEN_EXTERNAL_UNAVAILABLE'
    );
    await ctrl2.dispose();
  } finally {
    if (prevGlobalInit === undefined) delete globalThis[MAIN_INIT_SYMBOL];
    else globalThis[MAIN_INIT_SYMBOL] = prevGlobalInit;
    rmSafe(root);
  }
}));

// ============================================================================
// 4. host-settings-ui.js: Trust Review Strip, resolveActionErrorReason, Updates, Trusted Sources, Native Event Primordials
// ============================================================================

test('TC-V372-UI-01: buildTrustReviewStrip renders liveMainHookBundleSha256 & bilingual ko/en warning; handleApproveAddon sends both hashes and maps errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0076', async () => {
  const renSha = 'a'.repeat(64);
  const mhSha = 'b'.repeat(64);

  for (const lang of ['en', 'ko']) {
    const approveCalls = [];
    let nextApproveOutcome = { ok: false, reason: 'ERR_TRUST_MAIN_HOOK_SHA_CHANGED' };
    let approvedMainHookSha = null;

    const makeState = () => ({
      ok: true,
      host: { version: '3.7.2', buildSha8: 'u372' },
      summary: { totalCount: 1, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
      remoteBundle: { built: true, needsRebuild: false, buildSha8: 'rb1', buildCommand: 'extenra --build-remote' },
      addons: [
        {
          pluginId: 'mh-ui-plugin',
          displayName: 'MH UI Plugin',
          version: '2.0.0',
          trustLevel: 'trusted',
          trustApproved: false,
          liveRendererBundleSha256: renSha,
          approvedRendererBundleSha256: null,
          liveMainHookBundleSha256: mhSha,
          approvedMainHookBundleSha256: approvedMainHookSha,
          hasMainHook: true,
          capabilities: ['renderer', 'mainHook'],
          hasSettingsBridge: false,
          hasConfigBridge: false,
          desktopStatus: 'rejected',
          remoteEligible: false,
          remoteEnabled: false,
          remoteToggleable: false,
          remoteBlockedReason: 'ERR_TRUST_POLICY_NOT_APPROVED',
        },
      ],
    });

    const harness = mountSettingsUiHarness({
      lang,
      hostBridge: {
        getHostAdminState: async () => makeState(),
        approveAddonTrust: async (pluginId, opts) => {
          approveCalls.push({ pluginId, opts });
          if (nextApproveOutcome === 'THROW') throw new Error('APPROVE_RPC_CRASH');
          return { ...nextApproveOutcome, state: makeState() };
        },
        revokeAddonTrust: async () => ({ ok: false, reason: 'ERR_TRUST_POLICY_CORRUPTED', state: makeState() }),
      },
    });

    try {
      const shadow = await harness.open();
      findByAttr(shadow, 'data-ah-approve-trust', 'mh-ui-plugin').click();
      const strip = findByAttr(shadow, 'data-ah-trust-confirm', 'mh-ui-plugin');
      assert.ok(strip, 'Trust confirm strip must open');

      const stripText = collectText(strip);
      assert.ok(stripText.includes(renSha), 'Strip must render liveRendererSha256');
      assert.ok(stripText.includes(mhSha), 'Strip must render liveMainHookBundleSha256');
      if (lang === 'en') {
        assert.ok(stripText.includes('Main Hook Bundle SHA-256'));
        assert.ok(stripText.includes('Main Process Node.js hook (`mainHookScript`)'));
      } else {
        assert.ok(stripText.includes('메인 훅 번들 SHA-256'));
        assert.ok(stripText.includes('메인 프로세스 Node.js 훅(`mainHookScript`)'));
      }

      // Click Confirm -> forwards BOTH expectedRendererBundleSha256 and expectedMainHookBundleSha256
      findByAttr(shadow, 'data-ah-approve-confirm', 'mh-ui-plugin').click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(approveCalls.length, 1);
      assert.equal(Object.getPrototypeOf(approveCalls[0].opts), null);
      assert.deepEqual(
        { pluginId: approveCalls[0].pluginId, opts: { ...approveCalls[0].opts } },
        {
          pluginId: 'mh-ui-plugin',
          opts: { expectedRendererBundleSha256: renSha, expectedMainHookBundleSha256: mhSha },
        }
      );

      // Verify localized error banner for ERR_TRUST_MAIN_HOOK_SHA_CHANGED
      const alert1 = findByAttr(shadow, 'role', 'alert');
      assert.ok(alert1);
      if (lang === 'en') {
        assert.ok(collectText(alert1).includes('Main Hook bundle digest changed on disk'));
      } else {
        assert.ok(collectText(alert1).includes('메인 훅 번들이 변경되어'));
      }

      // ERR_TRUST_MAIN_HOOK_SHA_REQUIRED & ERR_TRUST_RENDERER_SHA_REQUIRED & thrown rejection
      approvedMainHookSha = 'c'.repeat(64);
      nextApproveOutcome = { ok: false, reason: 'ERR_TRUST_MAIN_HOOK_SHA_REQUIRED' };
      findByAttr(shadow, 'data-ah-approve-confirm', 'mh-ui-plugin').click();
      await new Promise((r) => setTimeout(r, 20));
      const stripChangedText = collectText(findByAttr(shadow, 'data-ah-trust-confirm', 'mh-ui-plugin'));
      if (lang === 'en') {
        assert.ok(stripChangedText.includes('Bundle updated since last approval'));
      } else {
        assert.ok(stripChangedText.includes('이전 승인 이후 번들이 변경되었습니다'));
      }

      nextApproveOutcome = { ok: false, reason: 'ERR_TRUST_RENDERER_SHA_REQUIRED' };
      findByAttr(shadow, 'data-ah-approve-confirm', 'mh-ui-plugin').click();
      await new Promise((r) => setTimeout(r, 20));
      const alertRenReq = collectText(findByAttr(shadow, 'role', 'alert'));
      if (lang === 'en') assert.ok(alertRenReq.includes('Bundle digest changed on disk'));
      else assert.ok(alertRenReq.includes('디스크 번들이 변경되어'));

      nextApproveOutcome = 'THROW';
      findByAttr(shadow, 'data-ah-approve-confirm', 'mh-ui-plugin').click();
      await new Promise((r) => setTimeout(r, 20));
      const rawCrashAlert = collectText(findByAttr(shadow, 'role', 'alert'));
      assert.ok(rawCrashAlert.length > 0);
      assert.equal(rawCrashAlert.includes('APPROVE_RPC_CRASH'), false);
    } finally {
      harness.hs.dispose();
    }
  }
}));

test('TC-V372-UI-02: resolveActionErrorReason maps every known error code in both en and ko and falls back to raw code', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0077', async () => {
  const errorExpectations = [
    ['ERR_INVALID_GITHUB_URL', 'Invalid GitHub repository URL', '올바른 GitHub 저장소 주소가 아닙니다'],
    ['ERR_GITHUB_NOT_EXTENRA_PLUGIN', 'valid Extenra manifest', '유효한 Extenra 매니페스트'],
    ['ERR_PLUGIN_PREBUILT_BUNDLE_MISSING', 'Prebuilt addon bundle is missing', '빌드된 애드온 번들이 없습니다'],
    ['ERR_GITHUB_REPO_NOT_FOUND', 'repository or tag was not found', '저장소 또는 태그를 찾을 수 없습니다'],
    ['ERR_HOST_VERSION_TOO_OLD', 'older than required', '요구 버전보다 낮습니다'],
    ['ERR_SLOT_CONFLICT', 'UI slot conflicts', 'UI 슬롯이 충돌합니다'],
    ['ERR_TRUST_SHA_CHANGED', 'Bundle digest changed on disk', '디스크 번들이 변경되어'],
    ['ERR_TRUST_RENDERER_SHA_REQUIRED', 'Bundle digest changed on disk', '디스크 번들이 변경되어'],
    ['ERR_TRUST_MAIN_HOOK_SHA_CHANGED', 'Main Hook bundle digest changed', '메인 훅 번들이 변경되어'],
    ['ERR_TRUST_MAIN_HOOK_SHA_REQUIRED', 'Main Hook bundle digest changed', '메인 훅 번들이 변경되어'],
    ['ERR_PLUGIN_ALREADY_INSTALLED', 'already installed', '이미 설치된 플러그인입니다'],
    ['ERR_PLUGIN_SOURCE_CONFLICT', 'conflicts with the source already bound', '바인딩된 GitHub 저장소와 일치하지 않습니다'],
    ['ERR_PLUGIN_SYNC_LOCK_BUSY', 'Another installation or update', '다른 설치 또는 업데이트 작업'],
    ['ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER', 'expanded permissions', '추가 권한을 요청하여'],
    ['ERR_UNTRUSTED_ASSET_SOURCE', 'Trusted Asset Sources allowlist', '신뢰 가능한 자산 소스 허용 목록에 없는'],
    ['ERR_UNTRUSTED_HOST_SOURCE', 'trusted Extenra source', 'Extenra 호스트 신뢰 소스와 일치하지 않습니다'],
    ['ERR_UNTRUSTED_NO_RELEASE', 'no immutable published GitHub Release', '게시된 정식 GitHub Release가 없어'],
    ['ERR_UNTRUSTED_DRAFT_RELEASE', 'draft GitHub Releases', 'Draft(임시) GitHub Release'],
    ['ERR_UNTRUSTED_PRERELEASE', 'prerelease updates are disabled', '사전 릴리즈(Prerelease)가 비활성화'],
    ['ERR_ASSET_DIGEST_MISMATCH', 'GitHub release digest', '릴리즈 다이제스트와 일치하지 않습니다'],
    ['ERR_ASSET_CHECKSUM_MISMATCH', 'SHA256SUMS', 'SHA256SUMS.txt 체크섬과 일치하지 않습니다'],
    ['ERR_ASSET_CHECKSUM_MISSING', 'required release checksum entry', '필수 체크섬(SHA256SUMS.txt) 항목이 누락'],
    ['ERR_ASSET_SIGNATURE_MISSING', 'Ed25519 release signature (.sig) is missing', '필수 Ed25519 릴리즈 서명(.sig) 파일이 없습니다'],
    ['ERR_ASSET_SIGNATURE_INVALID', 'signature verification failed', '릴리즈 서명 검증에 실패했습니다'],
    ['ERR_TRUSTED_PUBLIC_KEY_MISSING', 'Ed25519 public key is missing', 'Ed25519 공개 키가 설정되지 않았습니다'],
    ['ERR_INVALID_ED25519_PUBLIC_KEY', 'Invalid Ed25519 public key PEM', '올바른 Ed25519 공개 키(PEM) 형식이 아닙니다'],
    ['ERR_MANIFEST_INTEGRITY_MISMATCH', 'manifest integrity pin', '매니페스트 무결성 해시와 일치하지 않습니다'],
    ['ERR_RUNTIME_INTEGRITY_MISMATCH', 'Extenra runtime bundle failed integrity', 'Extenra 런타임 번들 무결성 검증에 실패'],
    ['ERR_UPDATE_DOWNGRADE_BLOCKED', 'not newer than currently installed', '현재 설치된 버전보다 높지 않은'],
    ['ERR_ALREADY_UP_TO_DATE', 'not newer than currently installed', '현재 설치된 버전보다 높지 않은'],
    ['ERR_UPDATE_PLUGIN_ID_MISMATCH', 'pluginId does not match', 'pluginId가 대상 플러그인과 일치하지 않습니다'],
    ['ERR_UPDATE_SOURCE_UNBOUND', 'No trusted GitHub repository is linked', '연결된 신뢰 GitHub 저장소가 아직 없습니다'],
    ['ERR_INVALID_GITHUB_OWNER', 'Invalid GitHub owner', '올바른 GitHub 소유자/조직 이름이 아닙니다'],
    ['ERR_UNKNOWN_SYNTH_CODE', 'ERR_UNKNOWN_SYNTH_CODE', 'ERR_UNKNOWN_SYNTH_CODE'],
  ];

  for (const lang of ['en', 'ko']) {
    let nextReason = 'ERR_INVALID_GITHUB_URL';
    const state = {
      ok: true,
      host: { version: '3.7.2', buildSha8: 'u372' },
      summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
      remoteBundle: { built: false, needsRebuild: true, buildCommand: 'extenra --build-remote' },
      addons: [],
    };
    const harness = mountSettingsUiHarness({
      lang,
      hostBridge: {
        getHostAdminState: async () => state,
        installAddonFromGitHub: async () => ({ ok: false, reason: nextReason, state }),
      },
    });
    try {
      const shadow = await harness.open();
      for (const [code, enNeedle, koNeedle] of errorExpectations) {
        nextReason = code;
        const input = findByAttr(shadow, 'data-ah-github-url', '1');
        input.value = 'https://github.com/acme/test';
        input.dispatchEvent({ type: 'input', isTrusted: true });
        findByAttr(shadow, 'data-ah-github-install-btn', '1').click();
        await new Promise((r) => setTimeout(r, 5));
        const alertText = collectText(findByAttr(shadow, 'role', 'alert'));
        const expectedNeedle = lang === 'en' ? enNeedle : koNeedle;
        assert.ok(
          alertText.includes(expectedNeedle),
          `[${lang}] ${code}: expected "${expectedNeedle}" in "${alertText}"`
        );
      }
    } finally {
      harness.hs.dispose();
    }
  }
}));

test('TC-V372-UI-03: Interactive Update Card, Trusted Sources, Plugin Update, Bind Source, Remote Bridge, Rebuild, and Clipboard UI handlers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0078', async () => {
  const calls = [];
  let autoEnabled = true;
  let owners = ['jaeseongs95'];
  let repos = [{ repo: 'acme/signed-addon', publicKeyPem: '-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----' }];
  let pendingRestart = null;
  let bridgeEnabled = false;
  let nextCheckOutcome = { ok: true };
  let nextHostUpdOutcome = { ok: true, applied: true, version: '3.8.0' };
  let nextPluginUpdOutcome = { ok: true, version: '2.1.0', requiresTrustApproval: false };
  let nextTsOutcome = { ok: true };
  let nextBindOutcome = { ok: true };
  let nextBridgeOutcome = { ok: true };
  let nextRebuildOutcome = { ok: true, buildSha8: 'newsha88' };
  let nextCopyPairingOutcome = { ok: true };

  const makeState = () => ({
    ok: true,
    host: { version: '3.7.2', buildSha8: 'u372' },
    summary: { totalCount: 2, desktopActiveCount: 2, remoteEligibleCount: 1, remoteEnabledCount: 1 },
    remoteBridge: {
      enabled: bridgeEnabled,
      running: bridgeEnabled,
      port: 19384,
      listeningPort: 19384,
      bindHost: '127.0.0.1',
      publicUrl: '',
      hasPairingCode: true,
    },
    remoteBundle: {
      built: true,
      needsRebuild: true,
      buildSha8: 'oldsha11',
      canRebuildInApp: true,
      hasUserscript: true,
      userscriptPath: 'C:\\extenra\\remote.user.js',
      hasExtension: true,
      extensionDir: 'C:\\extenra\\extension',
      buildCommand: 'extenra --build-remote',
      serveCommand: 'extenra --serve-remote',
    },
    updates: {
      host: { currentVersion: '3.7.2', latestVersion: '3.8.0', updateAvailable: true, source: 'jaeseongs95/extenra' },
      lastCheckedAt: '2026-12-01T00:00:00Z',
      pendingHostRestart: pendingRestart,
      trustedSources: {
        trustedOwners: owners.slice(),
        trustedRepos: repos.slice(),
        autoUpdate: { enabled: autoEnabled },
      },
    },
    addons: [
      {
        pluginId: 'updatable-addon',
        displayName: 'Updatable Addon',
        version: '2.0.0',
        trustLevel: 'trusted',
        trustApproved: true,
        liveRendererSha256: 'a'.repeat(64),
        approvedRendererSha256: 'a'.repeat(64),
        capabilities: ['renderer'],
        hasSettingsBridge: false,
        hasConfigBridge: false,
        desktopStatus: 'active',
        remoteEligible: true,
        remoteEnabled: true,
        remoteToggleable: true,
        updateSource: 'acme/updatable-addon',
        updateAvailable: true,
        latestVersion: '2.1.0',
        updateTrustedSource: true,
      },
      {
        pluginId: 'unbound-addon',
        displayName: 'Unbound Addon',
        version: '1.0.0',
        trustLevel: 'restricted',
        trustApproved: null,
        capabilities: ['renderer'],
        hasSettingsBridge: false,
        hasConfigBridge: false,
        desktopStatus: 'active',
        remoteEligible: false,
        remoteEnabled: false,
        remoteToggleable: false,
        remoteBlockedReason: 'ERR_UNSUPPORTED_HOST_CAPABILITY',
        updateSource: null,
        updateAvailable: false,
      },
    ],
  });

  const copiedViaNav = [];
  let failClipboardWrite = false;
  const harness = mountSettingsUiHarness({
    lang: 'en',
    winExtra: {
      navigator: {
        language: 'en-US',
        clipboard: {
          writeText: async (txt) => {
            if (failClipboardWrite) throw new Error('NO_CLIPBOARD');
            copiedViaNav.push(txt);
          },
        },
      },
    },
    hostBridge: {
      getHostAdminState: async () => makeState(),
      checkHostUpdates: async (opts) => {
        calls.push({ fn: 'checkHostUpdates', opts });
        if (nextCheckOutcome === 'THROW') throw new Error('CHK_CRASH');
        return { ...nextCheckOutcome, state: makeState() };
      },
      applyHostUpdate: async () => {
        calls.push({ fn: 'applyHostUpdate' });
        if (nextHostUpdOutcome === 'THROW') throw new Error('HOST_UPD_CRASH');
        if (nextHostUpdOutcome.ok && nextHostUpdOutcome.applied) {
          pendingRestart = { version: '3.8.0', buildSha8: 'staged88' };
        }
        return { ...nextHostUpdOutcome, state: makeState() };
      },
      applyPluginUpdate: async (pluginId) => {
        calls.push({ fn: 'applyPluginUpdate', pluginId });
        if (nextPluginUpdOutcome === 'THROW') throw new Error('PLUG_UPD_CRASH');
        return { ...nextPluginUpdOutcome, state: makeState() };
      },
      updateTrustedSources: async (patch) => {
        calls.push({ fn: 'updateTrustedSources', patch });
        if (nextTsOutcome === 'THROW') throw new Error('TS_CRASH');
        if (nextTsOutcome.ok) {
          if (patch.autoUpdate) autoEnabled = Boolean(patch.autoUpdate.enabled);
          if (patch.addOwner) owners.push(patch.addOwner);
          if (patch.removeOwner) owners = owners.filter((o) => o !== patch.removeOwner);
          if (patch.addRepo) repos.push(patch.addRepo);
          if (patch.removeRepo) repos = repos.filter((r) => r.repo !== patch.removeRepo);
        }
        return { ...nextTsOutcome, state: makeState() };
      },
      bindPluginUpdateSource: async (pluginId, repoUrl) => {
        calls.push({ fn: 'bindPluginUpdateSource', pluginId, repoUrl });
        if (nextBindOutcome === 'THROW') throw new Error('BIND_CRASH');
        return { ...nextBindOutcome, state: makeState() };
      },
      configureRemoteBridge: async (patch) => {
        calls.push({ fn: 'configureRemoteBridge', patch });
        if (nextBridgeOutcome === 'THROW') throw new Error('BRIDGE_CRASH');
        if (nextBridgeOutcome.ok && typeof patch.enabled === 'boolean') bridgeEnabled = patch.enabled;
        return { ...nextBridgeOutcome, state: makeState() };
      },
      rotateRemoteBridgeToken: async () => {
        calls.push({ fn: 'rotateRemoteBridgeToken' });
        return { ok: true, state: makeState() };
      },
      copyRemotePairingCode: async () => {
        calls.push({ fn: 'copyRemotePairingCode' });
        if (nextCopyPairingOutcome === 'THROW') throw new Error('PAIR_CRASH');
        return nextCopyPairingOutcome;
      },
      rebuildRemoteBundle: async () => {
        calls.push({ fn: 'rebuildRemoteBundle' });
        if (nextRebuildOutcome === 'THROW') throw new Error('REBUILD_CRASH');
        return { ...nextRebuildOutcome, state: makeState() };
      },
      installAddonFromGitHub: async () => ({ ok: true, pluginId: 'x', requiresTrustApproval: false, state: makeState() }),
      setRemoteAddonPreference: async () => ({ ok: false, reason: 'ERR_REMOTE_PREFS_WRITE', state: makeState() }),
    },
  });

  try {
    const shadow = await harness.open();

    // 1. Host Update Card: auto-update toggle, check updates (ok/err/throw), apply host update (ok/err/throw) + restart banner
    const autoToggle = findByAttr(shadow, 'data-ah-auto-update-toggle', '1');
    assert.ok(autoToggle);
    assert.equal(autoToggle.getAttribute('aria-checked'), 'true');
    autoToggle.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(autoEnabled, false);
    assert.equal(findByAttr(shadow, 'data-ah-auto-update-toggle', '1').getAttribute('aria-checked'), 'false');

    findByAttr(shadow, 'data-ah-check-updates', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'status')).includes('Checked trusted Extenra'));

    nextCheckOutcome = { ok: false, reason: 'ERR_UNTRUSTED_HOST_SOURCE' };
    findByAttr(shadow, 'data-ah-check-updates', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('trusted Extenra source'));

    nextCheckOutcome = 'THROW';
    findByAttr(shadow, 'data-ah-check-updates', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    const chkCrashAlert = collectText(findByAttr(shadow, 'role', 'alert'));
    assert.ok(chkCrashAlert.length > 0);
    assert.equal(chkCrashAlert.includes('CHK_CRASH'), false);

    findByAttr(shadow, 'data-ah-apply-host-update', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(findByAttr(shadow, 'data-ah-restart-required', '1'), 'Pending restart banner must appear after staged update');

    nextHostUpdOutcome = { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    findByAttr(shadow, 'data-ah-apply-host-update', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('runtime bundle failed integrity'));

    nextHostUpdOutcome = 'THROW';
    findByAttr(shadow, 'data-ah-apply-host-update', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    const hostUpdCrashAlert = collectText(findByAttr(shadow, 'role', 'alert'));
    assert.ok(hostUpdCrashAlert.length > 0);
    assert.equal(hostUpdCrashAlert.includes('HOST_UPD_CRASH'), false);

    // 2. Trusted Sources Panel: expand, add/remove owner, add/remove repo (with & without PEM), error/throw
    findByAttr(shadow, 'data-ah-trusted-sources-toggle', '1').click();
    assert.ok(findByAttr(shadow, 'data-ah-trusted-sources-panel', '1'));
    assert.ok(collectText(findByAttr(shadow, 'data-ah-trusted-sources-panel', '1')).includes('acme/signed-addon [Ed25519]'));

    const ownerInput = findByAttr(shadow, 'data-ah-add-owner-input', '1');
    ownerInput.value = 'new-org';
    ownerInput.dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-add-owner-btn', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(owners.includes('new-org'));

    findByAttr(shadow, 'data-ah-remove-owner', 'new-org').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(owners.includes('new-org'), false);

    const repoInput = findByAttr(shadow, 'data-ah-add-repo-input', '1');
    const pemInput = findByAttr(shadow, 'data-ah-add-repo-pem', '1');
    repoInput.value = 'org/plain-repo';
    repoInput.dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-add-repo-btn', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(repos.some((r) => r.repo === 'org/plain-repo' && !r.publicKeyPem));

    findByAttr(shadow, 'data-ah-add-repo-input', '1').value = 'org/signed-repo';
    findByAttr(shadow, 'data-ah-add-repo-input', '1').dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-add-repo-pem', '1').value = 'PEM-DATA';
    findByAttr(shadow, 'data-ah-add-repo-pem', '1').dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-add-repo-btn', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(repos.some((r) => r.repo === 'org/signed-repo' && r.publicKeyPem === 'PEM-DATA'));

    findByAttr(shadow, 'data-ah-remove-repo', 'org/plain-repo').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(repos.some((r) => r.repo === 'org/plain-repo'), false);

    nextTsOutcome = { ok: false, reason: 'ERR_INVALID_GITHUB_OWNER' };
    findByAttr(shadow, 'data-ah-add-owner-input', '1').value = 'bad!';
    findByAttr(shadow, 'data-ah-add-owner-input', '1').dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-add-owner-btn', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('Invalid GitHub owner'));

    nextTsOutcome = 'THROW';
    findByAttr(shadow, 'data-ah-add-owner-input', '1').value = 'crash';
    findByAttr(shadow, 'data-ah-add-owner-input', '1').dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-add-owner-btn', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    const tsCrashAlert = collectText(findByAttr(shadow, 'role', 'alert'));
    assert.ok(tsCrashAlert.length > 0);
    assert.equal(tsCrashAlert.includes('TS_CRASH'), false);

    // 3. Plugin Update button: success, requiresTrustApproval, error, throw
    findByAttr(shadow, 'data-ah-update-plugin', 'updatable-addon').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'status')).includes('v2.1.0'));

    nextPluginUpdOutcome = { ok: true, version: '2.2.0', requiresTrustApproval: true };
    findByAttr(shadow, 'data-ah-update-plugin', 'updatable-addon').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'status')).includes('Updated plugin'));

    nextPluginUpdOutcome = { ok: false, reason: 'ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER' };
    findByAttr(shadow, 'data-ah-update-plugin', 'updatable-addon').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('expanded permissions'));

    nextPluginUpdOutcome = 'THROW';
    findByAttr(shadow, 'data-ah-update-plugin', 'updatable-addon').click();
    await new Promise((r) => setTimeout(r, 15));
    const plugUpdCrashAlert = collectText(findByAttr(shadow, 'role', 'alert'));
    assert.ok(plugUpdCrashAlert.length > 0);
    assert.equal(plugUpdCrashAlert.includes('PLUG_UPD_CRASH'), false);

    // 4. Bind Plugin Source strip: open, empty error, save ok, error, throw, cancel
    findByAttr(shadow, 'data-ah-bind-source', 'unbound-addon').click();
    assert.ok(findByAttr(shadow, 'data-ah-bind-strip', 'unbound-addon'));
    findByAttr(shadow, 'data-ah-bind-save', 'unbound-addon').click();
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('Enter a GitHub repository URL'));

    const bindInput = findByAttr(shadow, 'data-ah-bind-input', 'unbound-addon');
    bindInput.value = 'acme/unbound-addon';
    bindInput.dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-bind-save', 'unbound-addon').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(findByAttr(shadow, 'data-ah-bind-strip', 'unbound-addon'), null);

    findByAttr(shadow, 'data-ah-bind-source', 'unbound-addon').click();
    nextBindOutcome = { ok: false, reason: 'ERR_PLUGIN_SOURCE_CONFLICT' };
    findByAttr(shadow, 'data-ah-bind-input', 'unbound-addon').value = 'evil/repo';
    findByAttr(shadow, 'data-ah-bind-input', 'unbound-addon').dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-bind-save', 'unbound-addon').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('conflicts with the source'));

    nextBindOutcome = 'THROW';
    findByAttr(shadow, 'data-ah-bind-save', 'unbound-addon').click();
    await new Promise((r) => setTimeout(r, 15));
    const bindCrashAlert = collectText(findByAttr(shadow, 'role', 'alert'));
    assert.ok(bindCrashAlert.length > 0);
    assert.equal(bindCrashAlert.includes('BIND_CRASH'), false);

    findByAttr(shadow, 'data-ah-bind-cancel', 'unbound-addon').click();
    assert.equal(findByAttr(shadow, 'data-ah-bind-strip', 'unbound-addon'), null);

    // 5. Remote Bridge inputs, save, toggle, rotate token, copy pairing code, rebuild bundle, remote toggle error
    const portInput = findByAttr(shadow, 'data-ah-bridge-port', '1');
    portInput.value = '19450';
    portInput.dispatchEvent({ type: 'input', isTrusted: true });
    const bindSelect = findByAttr(shadow, 'data-ah-bridge-bind', '1');
    bindSelect.value = '0.0.0.0';
    bindSelect.dispatchEvent({ type: 'change', isTrusted: true });
    const pubInput = findByAttr(shadow, 'data-ah-bridge-public-url', '1');
    pubInput.value = 'https://bridge.example.com';
    pubInput.dispatchEvent({ type: 'input', isTrusted: true });
    findByAttr(shadow, 'data-ah-bridge-save', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(calls.some((c) => c.fn === 'configureRemoteBridge' && c.patch.port === 19450 && c.patch.bindHost === '0.0.0.0'));

    findByAttr(shadow, 'data-ah-bridge-toggle', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(bridgeEnabled, true);

    nextBridgeOutcome = { ok: false, reason: 'ERR_PORT_IN_USE' };
    findByAttr(shadow, 'data-ah-bridge-toggle', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('ERR_PORT_IN_USE'));

    nextBridgeOutcome = 'THROW';
    findByAttr(shadow, 'data-ah-bridge-toggle', '1').click();
    await new Promise((r) => setTimeout(r, 15));
    const bridgeCrashAlert = collectText(findByAttr(shadow, 'role', 'alert'));
    assert.ok(bridgeCrashAlert.length > 0);
    assert.equal(bridgeCrashAlert.includes('BRIDGE_CRASH'), false);

    const rotateBtn = findByAttr(shadow, 'data-ah-bridge-rotate-token', '1');
    assert.ok(rotateBtn);
    rotateBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(calls.some((c) => c.fn === 'rotateRemoteBridgeToken'));

    const pairBtn = findByAttr(shadow, 'data-ah-bridge-copy-pairing', '1');
    assert.ok(pairBtn);
    pairBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(pairBtn.textContent, 'Copied');
    nextCopyPairingOutcome = 'THROW';
    pairBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(pairBtn.textContent, 'Copy failed');

    const rebuildBtn = findByAttr(shadow, 'data-ah-action', 'rebuild-bundle');
    assert.ok(rebuildBtn);
    rebuildBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'status')).includes('newsha88'));

    nextRebuildOutcome = { ok: false, reason: 'ERR_REBUILD_FAIL' };
    findByAttr(shadow, 'data-ah-action', 'rebuild-bundle').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('ERR_REBUILD_FAIL'));

    nextRebuildOutcome = 'THROW';
    findByAttr(shadow, 'data-ah-action', 'rebuild-bundle').click();
    await new Promise((r) => setTimeout(r, 15));
    const rebuildCrashAlert = collectText(findByAttr(shadow, 'role', 'alert'));
    assert.ok(rebuildCrashAlert.length > 0);
    assert.equal(rebuildCrashAlert.includes('REBUILD_CRASH'), false);

    // Remote addon toggle failure banner
    findByAttr(shadow, 'data-remote-toggle', 'updatable-addon').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(findByAttr(shadow, 'role', 'alert')).includes('ERR_REMOTE_PREFS_WRITE'));

    // Copy command button uses navigator.clipboard; fallback to execCommand when clipboard throws
    const copyCmdBtn = findByAttr(shadow, 'data-ah-action', 'copy-command');
    assert.ok(copyCmdBtn);
    copyCmdBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(copiedViaNav, ['extenra --build-remote']);

    failClipboardWrite = true;
    let execCopied = false;
    harness.doc.execCommand = (cmd) => {
      execCopied = cmd === 'copy';
      return true;
    };
    const origCreateEl = harness.doc.createElement.bind(harness.doc);
    harness.doc.createElement = (tag) => {
      const el = origCreateEl(tag);
      if (tag === 'textarea') el.select = () => {};
      return el;
    };
    const copyUserBtn = findByAttr(shadow, 'data-ah-action', 'copy-userscript-path');
    copyUserBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(execCopied, false, 'Deprecated document.execCommand must never be invoked');
    assert.equal(copyUserBtn.textContent, 'Copy failed');

    // Language switch button updates language to ko
    findByAttr(shadow, 'data-ah-lang', 'ko').click();
    assert.equal(harness.hs.getLanguage(), 'ko');
  } finally {
    harness.hs.dispose();
  }
}));

test('TC-V372-UI-04: Native DOM primordial isNativeTrustedEvent rejects forged events and accepts real non-configurable trusted events', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0079', async () => {
  // Build a minimal native-like DOM class hierarchy on `win` so captureDomPrimordials(win) takes the hasNativeDom=true path
  const BRAND = Symbol('nativeEvent');
  class NativeEvent {
    constructor(type, { isTrusted = false, currentTarget = null, ownNonConfig = false, ownGetter = false } = {}) {
      this[BRAND] = { type, isTrusted, currentTarget };
      if (ownNonConfig) {
        Object.defineProperty(this, 'isTrusted', { value: isTrusted, writable: false, configurable: false });
      } else if (ownGetter) {
        Object.defineProperty(this, 'isTrusted', {
          get() {
            return isTrusted;
          },
          configurable: false,
        });
      }
    }
    get type() {
      if (!this[BRAND]) throw new TypeError('Illegal invocation');
      return this[BRAND].type;
    }
    get isTrusted() {
      if (!this[BRAND]) throw new TypeError('Illegal invocation');
      return this[BRAND].isTrusted;
    }
    get currentTarget() {
      if (!this[BRAND]) throw new TypeError('Illegal invocation');
      return this[BRAND].currentTarget;
    }
  }

  class NativeEventTarget {
    constructor() {
      this._listeners = new Map();
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }
    dispatchRaw(type, ev) {
      for (const fn of (this._listeners.get(type) || []).slice()) fn(ev);
    }
  }

  class NativeNode extends NativeEventTarget {
    constructor(nodeType, ownerDocument) {
      super();
      this.nodeType = nodeType;
      this.style = {};
      Object.defineProperties(this, {
        ownerDocument: { value: ownerDocument, writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        parentElement: { value: null, writable: true, configurable: true, enumerable: false },
        childNodes: { value: [], writable: true, configurable: true, enumerable: false },
        children: { value: [], writable: true, configurable: true, enumerable: false },
        shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
        host: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument?.body || cur === this.ownerDocument?.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this.nodeType === 1 ? this : null;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
      return child;
    }
    removeChild(child) {
      this.childNodes = this.childNodes.filter((c) => c !== child);
      this.children = this.children.filter((c) => c !== child);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this.nodeType === 1 ? this : null;
      const idx = this.childNodes.indexOf(ref);
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
      if (child.nodeType === 1) {
        const ei = this.children.indexOf(ref);
        if (ei >= 0) this.children.splice(ei, 0, child);
        else this.children.push(child);
      }
      return child;
    }
  }

  class NativeElement extends NativeNode {
    constructor(tagName, ownerDocument) {
      super(1, ownerDocument);
      this.tagName = String(tagName || 'div').toUpperCase();
      this._attrs = new Map();
      this._text = '';
      this.className = '';
      this.shadowRoot = null;
      this._rect = { left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40 };
    }
    get textContent() {
      if (this.childNodes.length === 0) return this._text;
      return this.childNodes.map((c) => c.textContent || '').join('');
    }
    set textContent(v) {
      this.childNodes = [];
      this.children = [];
      this._text = String(v == null ? '' : v);
    }
    setAttribute(k, v) {
      this._attrs.set(String(k), String(v));
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) {
      return this._attrs.has(String(k)) ? this._attrs.get(String(k)) : null;
    }
    removeAttribute(k) {
      this._attrs.delete(String(k));
    }
    attachShadow({ mode }) {
      const sr = new NativeElement('#shadow-root', this.ownerDocument);
      sr.nodeType = 11;
      sr.mode = mode;
      sr.host = this;
      this.shadowRoot = sr;
      return sr;
    }
    getBoundingClientRect() {
      return this._rect;
    }
    cloneNode(deep) {
      const copy = new NativeElement(this.tagName, this.ownerDocument);
      copy.className = this.className;
      copy._text = this._text;
      for (const [k, v] of this._attrs.entries()) copy._attrs.set(k, v);
      if (deep) {
        for (const ch of this.childNodes) {
          copy.appendChild(ch.cloneNode ? ch.cloneNode(true) : this.ownerDocument.createTextNode(ch.nodeValue));
        }
      }
      return copy;
    }
    querySelectorAll(sel) {
      const out = [];
      const parts = String(sel || '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const matchPart = (c, p) => {
        if (p.startsWith('[') && p.endsWith(']')) {
          const inner = p.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq === -1) return c.getAttribute(inner) !== null;
          const k = inner.slice(0, eq).trim();
          const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
          return c.getAttribute(k) === v;
        }
        if (p.startsWith('.')) {
          return String(c.className || '').split(/\s+/).includes(p.slice(1));
        }
        return p.toUpperCase() === c.tagName;
      };
      const walk = (n) => {
        for (const c of n.children || []) {
          if (parts.some((p) => matchPart(c, p))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  class NativeDocument extends NativeNode {
    constructor() {
      super(9, null);
      this.ownerDocument = this;
      this.documentElement = new NativeElement('html', this);
      this.documentElement.lang = 'en';
      this.body = new NativeElement('body', this);
      this.documentElement.appendChild(this.body);
    }
    createElement(tag) {
      return new NativeElement(tag, this);
    }
    createTextNode(txt) {
      const n = new NativeNode(3, this);
      n.nodeValue = String(txt);
      n.textContent = String(txt);
      return n;
    }
    querySelectorAll(sel) {
      return this.documentElement.querySelectorAll(sel);
    }
    querySelector(sel) {
      return this.documentElement.querySelector(sel);
    }
  }

  const doc = new NativeDocument();
  const modal = doc.createElement('div');
  const aside = doc.createElement('aside');
  const nav = doc.createElement('div');
  const b1 = doc.createElement('button');
  b1.textContent = 'General';
  const b2 = doc.createElement('button');
  b2.textContent = 'Account';
  nav.appendChild(b1);
  nav.appendChild(b2);
  aside.appendChild(nav);
  const main = doc.createElement('main');
  modal.appendChild(aside);
  modal.appendChild(main);
  modal._rect = { left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 };
  aside._rect = { left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 };
  nav._rect = { left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 };
  main._rect = { left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 };
  doc.body.appendChild(modal);

  let checkCalls = 0;
  const win = {
    document: doc,
    Event: NativeEvent,
    EventTarget: NativeEventTarget,
    Element: NativeElement,
    Node: NativeNode,
    Document: NativeDocument,
    addEventListener() {},
    removeEventListener() {},
  };

  const hs = createHostSettingsUi(doc, win, {
    hostBridge: {
      getHostAdminState: async () => ({
        ok: true,
        host: { version: '3.7.2', buildSha8: 'u372' },
        summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
        remoteBundle: { built: false, needsRebuild: true, buildCommand: 'extenra --build-remote' },
        addons: [],
      }),
      checkHostUpdates: async () => {
        checkCalls += 1;
        return { ok: true };
      },
    },
  });

  try {
    assert.equal(hs.start(), true);
    assert.equal(hs.openPanel(), true);
    await new Promise((r) => setTimeout(r, 25));

    const sr = hs.getClosedShadowRoots()[0];
    const checkBtn = findByAttr(sr, 'data-ah-check-updates', '1');
    assert.ok(checkBtn);

    // 1. Plain forged object { isTrusted: true } fails internal-slot brand check -> rejected!
    checkBtn.dispatchRaw('click', { type: 'click', isTrusted: true, currentTarget: checkBtn });
    // 2. Real NativeEvent with isTrusted: false -> rejected!
    checkBtn.dispatchRaw('click', new NativeEvent('click', { isTrusted: false, currentTarget: checkBtn }));
    // 3. Real NativeEvent with wrong currentTarget -> rejected!
    checkBtn.dispatchRaw('click', new NativeEvent('click', { isTrusted: true, currentTarget: doc.body }));
    assert.equal(checkCalls, 0, 'All forged/untrusted/wrong-target events must be blocked');

    // 4. Genuine trusted NativeEvent with matching currentTarget -> accepted!
    checkBtn.dispatchRaw('click', new NativeEvent('click', { isTrusted: true, currentTarget: checkBtn }));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(checkCalls, 1);

    // 5. Also verify own-property fallback branch (Chromium-style Event with no prototype isTrusted getter)
    class OwnPropEvent {
      constructor(type, mode) {
        this[BRAND] = { type };
        if (mode === 'data-nonconfig') {
          Object.defineProperty(this, 'isTrusted', { value: true, writable: false, configurable: false });
        } else if (mode === 'getter-nonconfig') {
          Object.defineProperty(this, 'isTrusted', { get: () => true, configurable: false });
        } else if (mode === 'configurable') {
          Object.defineProperty(this, 'isTrusted', { value: true, writable: false, configurable: true });
        } else if (mode === 'writable') {
          Object.defineProperty(this, 'isTrusted', { value: true, writable: true, configurable: false });
        }
      }
      get type() {
        if (!this[BRAND]) throw new TypeError('Illegal invocation');
        return this[BRAND].type;
      }
    }
    const win2 = { ...win, Event: OwnPropEvent };
    const doc2 = new NativeDocument();
    const m2 = doc2.createElement('div');
    const a2 = doc2.createElement('aside');
    const n2 = doc2.createElement('div');
    const g2 = doc2.createElement('button');
    g2.textContent = 'General';
    const ac2 = doc2.createElement('button');
    ac2.textContent = 'Account';
    n2.appendChild(g2);
    n2.appendChild(ac2);
    a2.appendChild(n2);
    const main2 = doc2.createElement('main');
    m2.appendChild(a2);
    m2.appendChild(main2);
    m2._rect = modal._rect;
    a2._rect = aside._rect;
    n2._rect = nav._rect;
    main2._rect = main._rect;
    doc2.body.appendChild(m2);

    let checkCalls2 = 0;
    const hs2 = createHostSettingsUi(doc2, win2, {
      hostBridge: {
        getHostAdminState: async () => ({
          ok: true,
          host: { version: '3.7.2', buildSha8: 'u372' },
          summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
          remoteBundle: { built: false, needsRebuild: true, buildCommand: 'extenra --build-remote' },
          addons: [],
        }),
        checkHostUpdates: async () => {
          checkCalls2 += 1;
          return { ok: true };
        },
      },
    });
    try {
      hs2.start();
      hs2.openPanel();
      await new Promise((r) => setTimeout(r, 25));
      const btn2 = findByAttr(hs2.getClosedShadowRoots()[0], 'data-ah-check-updates', '1');
      assert.ok(btn2);
      btn2.dispatchRaw('click', new OwnPropEvent('click', 'configurable'));
      btn2.dispatchRaw('click', new OwnPropEvent('click', 'writable'));
      assert.equal(checkCalls2, 0);

      btn2.dispatchRaw('click', new OwnPropEvent('click', 'data-nonconfig'));
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(checkCalls2, 1);

      const btn2Again = findByAttr(hs2.getClosedShadowRoots()[0], 'data-ah-check-updates', '1');
      btn2Again.dispatchRaw('click', new OwnPropEvent('click', 'getter-nonconfig'));
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(checkCalls2, 2);
    } finally {
      hs2.dispose();
    }
  } finally {
    hs.dispose();
  }
}));

test('TC-V398-UI-REBUILD: host-settings-ui keeps rebuild button visible (disabled) with actionable hint when canRebuildInApp is false', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0080', async () => {
  let rebuildCalls = 0;
  let cliMetaError = 'ERR_HOST_CLI_ENTRY_MISSING';
  let canRebuild = false;
  const harness = mountSettingsUiHarness({
    lang: 'ko',
    hostBridge: {
      getHostAdminState: async () => ({
        ok: true,
        host: { version: '3.9.8', buildSha8: 'b398', hostLocale: 'ko' },
        summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
        remoteBundle: {
          built: true,
          needsRebuild: true,
          canRebuildInApp: canRebuild,
          cliMetaError,
          buildCommand: 'addon-host --build-remote --out-dir "C:\\demo\\remote-dist"',
        },
        addons: [],
      }),
      rebuildRemoteBundle: async () => {
        rebuildCalls += 1;
        return { ok: true, buildSha8: 'rebuilt8' };
      },
    },
  });
  try {
    const shadow = await harness.open();
    const rebuildBtn = findByAttr(shadow, 'data-ah-action', 'rebuild-bundle');
    assert.ok(rebuildBtn, 'rebuild button must stay visible even when canRebuildInApp is false');
    assert.equal(rebuildBtn.disabled, true);
    assert.equal(rebuildBtn.getAttribute('data-ah-rebuild-unavailable'), 'true');
    assert.equal(rebuildBtn.getAttribute('aria-disabled'), 'true');

    // Clicking disabled rebuild button must not invoke hostBridge.rebuildRemoteBundle
    rebuildBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(rebuildCalls, 0);

    // Copy command button becomes primary fallback CTA when needsRebuild && !canRebuildInApp
    const copyCmdBtn = findByAttr(shadow, 'data-ah-action', 'copy-command');
    assert.ok(copyCmdBtn);
    assert.ok(copyCmdBtn.className.includes('ah-btn-primary'));

    // Actionable Korean guidance shown for ERR_HOST_CLI_ENTRY_MISSING
    const hintEl = findByAttr(shadow, 'data-ah-rebuild-unavailable-hint', '1');
    assert.ok(hintEl);
    assert.ok(collectText(hintEl).includes('host-cli.json'));
    assert.ok(collectText(hintEl).includes('--upgrade'));

    // Generic missing CLI fallback message in English
    cliMetaError = 'ERR_HOST_CLI_META_MISSING';
    findByAttr(shadow, 'data-ah-lang', 'en').click();
    await harness.hs.refresh();
    await new Promise((r) => setTimeout(r, 15));
    const hintEn = findByAttr(shadow, 'data-ah-rebuild-unavailable-hint', '1');
    assert.ok(hintEn);
    assert.ok(collectText(hintEn).includes('PATH'));

    // Once CLI is restored and panel refreshed, button re-enables and triggers rebuild
    canRebuild = true;
    cliMetaError = null;
    await harness.hs.refresh();
    await new Promise((r) => setTimeout(r, 15));
    const activeBtn = findByAttr(shadow, 'data-ah-action', 'rebuild-bundle');
    assert.ok(activeBtn);
    assert.equal(activeBtn.disabled, false);
    assert.equal(findByAttr(shadow, 'data-ah-rebuild-unavailable-hint', '1'), null);
    activeBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(rebuildCalls, 1);
  } finally {
    harness.hs.dispose();
  }
}));
