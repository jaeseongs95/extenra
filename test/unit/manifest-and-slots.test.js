'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  compareSemver,
  createManifestValidator,
  validateAddonManifest,
  detectSlotConflicts,
  KO_TRANSLATOR_MANIFEST,
  STATUSBAR_MANIFEST,
  MCP_MANAGER_MANIFEST,
} = require('./manifest-and-slots.helpers');
veridgerKind('UNIT');

test('TC-002: valid AddonManifest.v4 manifests pass and default strictTrustPolicy enforces trustLevel:"trusted" for privileged capabilities; v1/v2/v3 rejected', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0014', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0399'], () => {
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
}));

test('TC-003: invalid schema, duplicate slotId in manifest, compatibility mismatch, and document-transform without native-host-only fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0015', () => {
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
}));

test('TC-005: slot, storageNamespace, and ipcChannelPrefix collision detection; custom slots coexist', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0016', () => {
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
}));

test('TC-021a: trustLevel policy blocks mainHook & document-transform for restricted addons and under strictTrustPolicy', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0017', () => {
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
}));

test('TC-023b: createManifestValidator works purely with an in-memory FileSystemPort without OS fs access', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0018', () => {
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
}));
