'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  compareSemver,
  createManifestValidator,
  validateAddonManifest,
} = require('../../src/core/manifest-validator');
const { detectSlotConflicts } = require('../../src/core/slot-registry');
const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const KO_TRANSLATOR_MANIFEST = {
  schemaVersion: 4,
  pluginId: 'ko-thought-translator',
  displayName: 'Antigravity Korean Translator',
  version: '2.0.0',
  compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '1.0.0' },
  capabilities: ['renderer'],
  entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null },
  uiSlots: [{ slot: 'document-transform', slotId: 'ko-translator.native-app', scope: 'native-host-only' }],
  isolation: {
    noTranslate: false,
    i18nSelfManaged: true,
    respectsNoTranslate: true,
    storageNamespace: 'ko-thought-translator',
  },
  loadOrder: 20,
};

const STATUSBAR_MANIFEST = {
  schemaVersion: 4,
  pluginId: 'antigravity-statusbar',
  displayName: 'Antigravity Statusbar',
  version: '3.1.0',
  capabilities: ['renderer'],
  entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null },
  uiSlots: [{ slot: 'status-bar', slotId: 'antigravity-statusbar.root', exclusive: true }],
  isolation: {
    noTranslate: true,
    i18nSelfManaged: true,
    respectsNoTranslate: true,
    storageNamespace: 'antigravity-statusbar',
  },
  loadOrder: 50,
};

const MCP_MANAGER_MANIFEST = {
  schemaVersion: 4,
  pluginId: 'antigravity-mcp-manager',
  displayName: 'Antigravity MCP Manager',
  version: '2.1.0',
  capabilities: ['mainHook', 'renderer'],
  entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: 'scripts/electron-hook.cjs' },
  uiSlots: [{ slot: 'settings-pane', slotId: 'antigravity-mcp-manager.pane', exclusive: false }],
  isolation: {
    noTranslate: true,
    i18nSelfManaged: true,
    respectsNoTranslate: true,
    storageNamespace: 'antigravity-mcp-manager',
    ipcChannelPrefix: 'mcp-manager:',
  },
  loadOrder: 60,
};

test('TC-002: valid AddonManifest.v4 manifests pass and default strictTrustPolicy enforces trustLevel:"trusted" for privileged capabilities; v1/v2/v3 rejected', () => {
  // v1/v2/v3 manifests are fail-closed rejected in v6.0.0
  assert.equal(
    validateAddonManifest({ ...STATUSBAR_MANIFEST, schemaVersion: 1 }, { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' }).reason,
    'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION'
  );
  assert.equal(
    validateAddonManifest({ ...STATUSBAR_MANIFEST, schemaVersion: 2 }, { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' }).reason,
    'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION'
  );
  assert.equal(
    validateAddonManifest({ ...STATUSBAR_MANIFEST, schemaVersion: 3 }, { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' }).reason,
    'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION'
  );

  // Default strictTrustPolicy: true requires explicit trustLevel: 'trusted' for document-transform & mainHook
  assert.equal(
    validateAddonManifest(STATUSBAR_MANIFEST, { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' }).ok,
    true
  );
  assert.equal(
    validateAddonManifest(KO_TRANSLATOR_MANIFEST, { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' }).reason,
    'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN'
  );
  assert.equal(
    validateAddonManifest(MCP_MANAGER_MANIFEST, { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' }).reason,
    'ERR_RESTRICTED_MAIN_HOOK_FORBIDDEN'
  );

  // With explicit trustLevel: 'trusted', privileged v4 manifests pass validation & flag requiresTrustApproval: true
  const trustedKo = validateAddonManifest(
    { ...KO_TRANSLATOR_MANIFEST, trustLevel: 'trusted' },
    { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' }
  );
  assert.equal(trustedKo.ok, true);
  assert.equal(trustedKo.requiresTrustApproval, true);
  const trustedMcp = validateAddonManifest(
    { ...MCP_MANAGER_MANIFEST, trustLevel: 'trusted' },
    { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' }
  );
  assert.equal(trustedMcp.ok, true);
  assert.equal(trustedMcp.requiresTrustApproval, true);

  // Explicit strictTrustPolicy: false still enforces explicit trustLevel: "trusted" on v4 privileged manifests
  for (const m of [
    { ...KO_TRANSLATOR_MANIFEST, trustLevel: 'trusted' },
    STATUSBAR_MANIFEST,
    { ...MCP_MANAGER_MANIFEST, trustLevel: 'trusted' },
  ]) {
    const res = validateAddonManifest(m, {
      hostProfileId: 'antigravity-desktop',
      hostVersion: '6.0.0',
      strictTrustPolicy: false,
    });
    assert.equal(res.ok, true, `Expected ${m.pluginId} manifest to be valid: ${JSON.stringify(res)}`);
  }
});

test('TC-003: invalid schema, duplicate slotId in manifest, compatibility mismatch, and document-transform without native-host-only fail closed', () => {
  assert.equal(validateAddonManifest({ ...STATUSBAR_MANIFEST, extraKey: true }).reason, 'ERR_MANIFEST_SCHEMA_INVALID');
  assert.equal(validateAddonManifest({ ...STATUSBAR_MANIFEST, version: 'v3.1' }).reason, 'ERR_MANIFEST_SCHEMA_INVALID');
  assert.equal(
    validateAddonManifest({ ...STATUSBAR_MANIFEST, entry: { rendererBundle: null, mainHookScript: null } }).reason,
    'ERR_MISSING_RENDERER_ENTRY'
  );
  // compatibility.hostProfile & minHostVersion enforcement
  assert.equal(
    validateAddonManifest(KO_TRANSLATOR_MANIFEST, { hostProfileId: 'other-host', hostVersion: '1.0.0' }).reason,
    'ERR_INCOMPATIBLE_HOST_PROFILE'
  );
  assert.equal(
    validateAddonManifest(
      { ...KO_TRANSLATOR_MANIFEST, compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.5.0' } },
      { hostProfileId: 'antigravity-desktop', hostVersion: '1.0.0' }
    ).reason,
    'ERR_INCOMPATIBLE_HOST_VERSION'
  );
  // Strict SemVer 2.0.0 prerelease precedence & fail-closed on unparseable versions
  assert.ok(compareSemver('1.0.1-alpha.1', '1.0.1-beta.1') < 0);
  assert.ok(compareSemver('1.0.1-beta.1', '1.0.1') < 0);
  assert.equal(compareSemver('not-a-semver', '1.0.0'), null);
  assert.equal(
    validateAddonManifest(
      { ...KO_TRANSLATOR_MANIFEST, compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '1.0.1' } },
      { hostProfileId: 'antigravity-desktop', hostVersion: '1.0.1-rc.1' }
    ).reason,
    'ERR_INCOMPATIBLE_HOST_VERSION'
  );
  assert.equal(
    validateAddonManifest(
      { ...KO_TRANSLATOR_MANIFEST, compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '1.0.0' } },
      { hostProfileId: 'antigravity-desktop', hostVersion: 'invalid-ver' }
    ).reason,
    'ERR_INCOMPATIBLE_HOST_VERSION'
  );
  // explicit hostVersion: null fails closed; prerelease minHostVersion is accepted by schema & compared
  assert.equal(
    validateAddonManifest(
      { ...KO_TRANSLATOR_MANIFEST, compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '1.0.0' } },
      { hostProfileId: 'antigravity-desktop', hostVersion: null }
    ).reason,
    'ERR_INCOMPATIBLE_HOST_VERSION'
  );
  assert.equal(
    validateAddonManifest(
      {
        ...KO_TRANSLATOR_MANIFEST,
        trustLevel: 'trusted',
        compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '1.0.1-alpha.1' },
      },
      { hostProfileId: 'antigravity-desktop', hostVersion: '1.0.1-beta.1' }
    ).ok,
    true
  );
  assert.equal(
    validateAddonManifest(
      { ...KO_TRANSLATOR_MANIFEST, compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '1.0.1-01' } },
      { hostProfileId: 'antigravity-desktop', hostVersion: '1.0.1' }
    ).reason,
    'ERR_MANIFEST_SCHEMA_INVALID'
  );
  // document-transform MUST explicitly specify scope: "native-host-only"
  assert.equal(
    validateAddonManifest({
      ...KO_TRANSLATOR_MANIFEST,
      uiSlots: [{ slot: 'document-transform', slotId: 'ko-translator.native-app' }],
    }).reason,
    'ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED'
  );
  // duplicate slotId inside the same manifest
  assert.equal(
    validateAddonManifest({
      ...STATUSBAR_MANIFEST,
      uiSlots: [
        { slot: 'status-bar', slotId: 'dup.slot' },
        { slot: 'overlay', slotId: 'dup.slot' },
      ],
    }).reason,
    'ERR_DUPLICATE_SLOT_ID_IN_MANIFEST'
  );
});

test('TC-004: path traversal, absolute paths, and <pluginsRoot>/<pluginId> symlink escape are rejected', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-manifest-'));
  const nodeFsPort = createNodeFileSystemPort();
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'antigravity-statusbar');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = function activate() {};\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'escape.js'), 'module.exports = function activate() {};\n', 'utf8');

    // P2: checkFilesExist:true without fsPort must fail closed explicitly
    const noPortRes = validateAddonManifest(STATUSBAR_MANIFEST, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
    });
    assert.equal(noPortRes.ok, false);
    assert.equal(noPortRes.reason, 'ERR_FS_PORT_REQUIRED');

    const okRes = validateAddonManifest(STATUSBAR_MANIFEST, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: nodeFsPort,
    });
    assert.equal(okRes.ok, true);

    const traversal = validateAddonManifest(
      { ...STATUSBAR_MANIFEST, entry: { rendererBundle: { rootDir: 'src', entryFile: '../../escape.js', format: 'cjs' }, mainHookScript: null } },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: nodeFsPort }
    );
    assert.equal(traversal.ok, false);
    assert.equal(traversal.reason, 'ERR_RENDERER_BUNDLE_ENTRY_ESCAPE');

    const rootTraversal = validateAddonManifest(
      { ...STATUSBAR_MANIFEST, entry: { rendererBundle: { rootDir: '../../outside', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null } },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: nodeFsPort }
    );
    assert.equal(rootTraversal.ok, false);
    assert.equal(rootTraversal.reason, 'ERR_BUNDLE_UNSAFE_PATH');

    const abs = validateAddonManifest(
      { ...STATUSBAR_MANIFEST, entry: { rendererBundle: { rootDir: 'src', entryFile: path.join(dir, 'escape.js'), format: 'cjs' }, mainHookScript: null } },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: nodeFsPort }
    );
    assert.equal(abs.ok, false);
    assert.equal(abs.reason, 'ERR_BUNDLE_UNSAFE_PATH');

    // symlinked <pluginsRoot>/<pluginId> pointing outside pluginsRoot must be rejected
    const outsidePluginDir = path.join(dir, 'outside-evil-plugin');
    fs.mkdirSync(path.join(outsidePluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(outsidePluginDir, 'src', 'index.js'), 'module.exports = function activate() {};\n', 'utf8');
    const symlinkDir = path.join(pluginsRoot, 'symlink-escape-plugin');
    fs.symlinkSync(outsidePluginDir, symlinkDir, 'junction');

    const symRes = validateAddonManifest(
      { ...STATUSBAR_MANIFEST, pluginId: 'symlink-escape-plugin' },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: nodeFsPort }
    );
    assert.equal(symRes.ok, false);
    assert.equal(symRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TC-005: slot, storageNamespace, and ipcChannelPrefix collision detection; custom slots coexist', () => {
  const coexist = detectSlotConflicts([KO_TRANSLATOR_MANIFEST, STATUSBAR_MANIFEST, MCP_MANAGER_MANIFEST]);
  assert.equal(coexist.ok, true);

  // Exclusive slot collision
  const dupExclusive = detectSlotConflicts([
    STATUSBAR_MANIFEST,
    {
      ...STATUSBAR_MANIFEST,
      pluginId: 'another-statusbar',
      isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'another-statusbar' },
      uiSlots: [{ slot: 'status-bar', slotId: 'another-statusbar.root', exclusive: false }],
    },
  ]);
  assert.equal(dupExclusive.ok, false);
  assert.equal(dupExclusive.conflicts[0].kind, 'EXCLUSIVE_SLOT_CONFLICT');

  // storageNamespace conflict (including implicit default pluginId when storageNamespace omitted)
  const dupNs = detectSlotConflicts([
    STATUSBAR_MANIFEST,
    {
      ...MCP_MANAGER_MANIFEST,
      isolation: { ...MCP_MANAGER_MANIFEST.isolation, storageNamespace: 'antigravity-statusbar' },
    },
  ]);
  assert.equal(dupNs.ok, false);
  assert.equal(dupNs.conflicts[0].code, 'ERR_NAMESPACE_CONFLICT');

  const dupImplicitNs = detectSlotConflicts([
    {
      ...STATUSBAR_MANIFEST,
      pluginId: 'implicit-ns-owner',
      uiSlots: [{ slot: 'overlay', slotId: 'implicit-ns-owner.slot' }],
      isolation: { noTranslate: true, i18nSelfManaged: true },
    },
    {
      ...MCP_MANAGER_MANIFEST,
      pluginId: 'explicit-ns-collider',
      uiSlots: [{ slot: 'settings-pane', slotId: 'explicit-ns-collider.slot' }],
      isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'implicit-ns-owner' },
    },
  ]);
  assert.equal(dupImplicitNs.ok, false);
  assert.equal(dupImplicitNs.conflicts[0].code, 'ERR_NAMESPACE_CONFLICT');

  // ipcChannelPrefix overlap conflict
  const dupIpc = detectSlotConflicts([
    MCP_MANAGER_MANIFEST,
    {
      ...STATUSBAR_MANIFEST,
      pluginId: 'ipc-collider',
      uiSlots: [{ slot: 'overlay', slotId: 'ipc-collider.overlay' }],
      isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'ipc-collider', ipcChannelPrefix: 'mcp-manager:sub:' },
    },
  ]);
  assert.equal(dupIpc.ok, false);
  assert.equal(dupIpc.conflicts[0].code, 'ERR_IPC_PREFIX_CONFLICT');

  // Two plugins using `custom` slot with distinct slotIds coexist even with exclusive:true
  const customCoexist = detectSlotConflicts([
    {
      ...STATUSBAR_MANIFEST,
      pluginId: 'custom-a',
      isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'custom-a' },
      uiSlots: [{ slot: 'custom', slotId: 'custom-a.panel', exclusive: true }],
    },
    {
      ...STATUSBAR_MANIFEST,
      pluginId: 'custom-b',
      isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'custom-b' },
      uiSlots: [{ slot: 'custom', slotId: 'custom-b.panel', exclusive: true }],
    },
  ]);
  assert.equal(customCoexist.ok, true);
});

test('TC-021a: trustLevel policy blocks mainHook & document-transform for restricted addons and under strictTrustPolicy', () => {
  // Explicit trustLevel: "restricted" with mainHook -> fail closed
  const restrictedMain = validateAddonManifest({
    ...MCP_MANAGER_MANIFEST,
    trustLevel: 'restricted',
  });
  assert.equal(restrictedMain.ok, false);
  assert.equal(restrictedMain.reason, 'ERR_RESTRICTED_MAIN_HOOK_FORBIDDEN');

  // Explicit trustLevel: "restricted" with document-transform -> fail closed
  const restrictedDocTransform = validateAddonManifest({
    ...KO_TRANSLATOR_MANIFEST,
    trustLevel: 'restricted',
  });
  assert.equal(restrictedDocTransform.ok, false);
  assert.equal(restrictedDocTransform.reason, 'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN');

  // Omitted trustLevel under strictTrustPolicy: true -> defaults to restricted and fails closed
  const strictImplicitMain = validateAddonManifest(MCP_MANAGER_MANIFEST, { strictTrustPolicy: true });
  assert.equal(strictImplicitMain.ok, false);
  assert.equal(strictImplicitMain.reason, 'ERR_RESTRICTED_MAIN_HOOK_FORBIDDEN');

  const strictImplicitDoc = validateAddonManifest(KO_TRANSLATOR_MANIFEST, { strictTrustPolicy: true });
  assert.equal(strictImplicitDoc.ok, false);
  assert.equal(strictImplicitDoc.reason, 'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN');

  // Explicit trustLevel: "trusted" passes under strictTrustPolicy: true
  const trustedMain = validateAddonManifest(
    { ...MCP_MANAGER_MANIFEST, trustLevel: 'trusted' },
    { strictTrustPolicy: true }
  );
  assert.equal(trustedMain.ok, true);
  assert.equal(trustedMain.trustLevel, 'trusted');
  assert.equal(trustedMain.implicitTrustLevel, false);

  const trustedDoc = validateAddonManifest(
    { ...KO_TRANSLATOR_MANIFEST, trustLevel: 'trusted' },
    { strictTrustPolicy: true }
  );
  assert.equal(trustedDoc.ok, true);
  assert.equal(trustedDoc.trustLevel, 'trusted');
  assert.equal(trustedDoc.hasDocumentTransformSlot, true);

  // Invalid trustLevel enum value rejected by JSON Schema
  assert.equal(
    validateAddonManifest({ ...STATUSBAR_MANIFEST, trustLevel: 'superadmin' }).reason,
    'ERR_MANIFEST_SCHEMA_INVALID'
  );
});

test('TC-023b: createManifestValidator works purely with an in-memory FileSystemPort without OS fs access', () => {
  const virtualFiles = new Set([
    '/mem/plugins/antigravity-statusbar/src/index.js',
    '/mem/plugins/evil-link/src/index.js',
  ]);
  const virtualDirs = new Set([
    '/mem/plugins',
    '/mem/plugins/antigravity-statusbar',
    '/mem/plugins/antigravity-statusbar/src',
    '/mem/plugins/evil-link',
    '/mem/plugins/evil-link/src',
  ]);
  const virtualSymlinks = new Map([['/mem/plugins/evil-link', '/outside/evil']]);
  const normalize = (p) => {
    const raw = String(p || '').replace(/\\/g, '/');
    const isAbs = raw.startsWith('/');
    const parts = raw.split('/');
    const stack = [];
    for (const seg of parts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
        else if (!isAbs) stack.push('..');
      } else {
        stack.push(seg);
      }
    }
    return (isAbs ? '/' : '') + stack.join('/');
  };
  const memFsPort = Object.freeze({
    sep: '/',
    normalize,
    join(...segs) {
      return normalize(segs.filter(Boolean).join('/'));
    },
    resolve(...segs) {
      let acc = '';
      for (const s of segs) {
        if (!s) continue;
        acc = String(s).startsWith('/') ? String(s) : acc ? `${acc}/${s}` : String(s);
      }
      return normalize(acc.startsWith('/') ? acc : '/' + acc);
    },
    relative(from, to) {
      const f = normalize(from).split('/').filter(Boolean);
      const t = normalize(to).split('/').filter(Boolean);
      let i = 0;
      while (i < f.length && i < t.length && f[i] === t[i]) i++;
      return [...Array(f.length - i).fill('..'), ...t.slice(i)].join('/');
    },
    isAbsolute(p) {
      return String(p || '').startsWith('/');
    },
    existsSync(p) {
      const n = normalize(p);
      return virtualFiles.has(n) || virtualDirs.has(n) || virtualSymlinks.has(n);
    },
    realpathSync(p) {
      const n = normalize(p);
      for (const [link, target] of virtualSymlinks.entries()) {
        if (n === link || n.startsWith(link + '/')) {
          return normalize(target + n.slice(link.length));
        }
      }
      return n;
    },
    isFileSync(p) {
      return virtualFiles.has(normalize(p));
    },
    isDirectorySync(p) {
      return virtualDirs.has(normalize(p));
    },
    isSymbolicLinkSync(p) {
      return virtualSymlinks.has(normalize(p));
    },
  });

  const validator = createManifestValidator({ fsPort: memFsPort });
  const okRes = validator.validate(STATUSBAR_MANIFEST, {
    pluginsRootDir: '/mem/plugins',
    checkFilesExist: true,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.resolvedEntries.rendererBundleRoot, '/mem/plugins/antigravity-statusbar/src');
  assert.equal(okRes.resolvedEntries.rendererBundleEntry, '/mem/plugins/antigravity-statusbar/src/index.js');
  assert.equal(okRes.resolvedEntries.rendererBundleEntryKey, 'index.js');

  const missingRes = validator.validate(
    { ...STATUSBAR_MANIFEST, entry: { rendererBundle: { rootDir: 'src', entryFile: 'missing.js', format: 'cjs' }, mainHookScript: null } },
    { pluginsRootDir: '/mem/plugins', checkFilesExist: true }
  );
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.reason, 'ERR_BUNDLE_MODULE_NOT_FOUND');

  const symEscape = validator.validate(
    { ...STATUSBAR_MANIFEST, pluginId: 'evil-link' },
    { pluginsRootDir: '/mem/plugins', checkFilesExist: true }
  );
  assert.equal(symEscape.ok, false);
  assert.equal(symEscape.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');
});

test('TC-025a (Framework UI Regions & Modal Slots): schema and slot-registry support overview-pane, page-section, modal, and semantic anchor metadata', () => {
  const multiRegionManifest = {
    schemaVersion: 4,
    pluginId: 'multi-region-addon',
    displayName: 'Multi-Region Addon',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null },
    uiSlots: [
      { slot: 'overview-pane', slotId: 'multi-region.overview', anchor: 'overview-pane' },
      { slot: 'page-section', slotId: 'multi-region.automation', anchor: 'automation-page' },
      { slot: 'page-section', slotId: 'multi-region.customizations', anchor: 'customizations-page' },
      { slot: 'modal', slotId: 'multi-region.quick-modal' },
    ],
    isolation: {
      noTranslate: true,
      i18nSelfManaged: true,
      respectsNoTranslate: true,
      storageNamespace: 'multi-region-addon',
    },
    loadOrder: 40,
  };
  const val = validateAddonManifest(multiRegionManifest);
  assert.equal(val.ok, true);
  const slotRes = detectSlotConflicts([multiRegionManifest, STATUSBAR_MANIFEST]);
  assert.equal(slotRes.ok, true);
  assert.equal(slotRes.slots.bySlot['page-section'].length, 2);
  assert.equal(slotRes.slots.bySlot['page-section'][0].anchor, 'automation-page');
  assert.equal(slotRes.slots.bySlot.modal[0].slotId, 'multi-region.quick-modal');
});
