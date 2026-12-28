'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  validateHostProfile,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  ACTIVE_HOST_ATTR,
  bootRemoteWebHost,
  buildRendererKernelBundleSource,
  REMOTE_BROWSER_MODULES,
  verifyRemoteBundleAst,
  makeModuleBundleAddon,
  REPO_ROOT,
  makeMockDom,
} = require('./v23-remote-web-adapter.helpers');
veridgerKind('UI');

test('TC-RW-001: src/adapters/remote-web/ has zero vendor literals, zero HTML sinks, and browser modules have zero Node imports', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0013', () => {
  const adapterDir = path.join(REPO_ROOT, 'src', 'adapters', 'remote-web');
  const allFiles = fs.readdirSync(adapterDir).filter((n) => n.endsWith('.js'));
  assert.ok(allFiles.length >= 6);

  const vendorForbidden = [/antigravity/i, /data-agy-/i, /\bAGY_/];
  for (const name of allFiles) {
    const full = path.join(adapterDir, name);
    const src = fs.readFileSync(full, 'utf8');
    for (const re of vendorForbidden) {
      assert.equal(re.test(src), false, `Vendor literal ${re} leaked into src/adapters/remote-web/${name}`);
    }
  }

  const nodeForbidden = [
    /require\(['"](?:node:)?fs['"]\)/,
    /require\(['"](?:node:)?path['"]\)/,
    /require\(['"](?:node:)?os['"]\)/,
    /require\(['"](?:node:)?crypto['"]\)/,
    /require\(['"]electron['"]\)/,
  ];
  for (const relId of REMOTE_BROWSER_MODULES) {
    const name = relId.slice(2);
    const src = fs.readFileSync(path.join(adapterDir, name), 'utf8');
    for (const re of nodeForbidden) {
      assert.equal(re.test(src), false, `Node/Electron import ${re} leaked into browser module ${name}`);
    }
    const astCheck = verifyRemoteBundleAst(src, { isHostBundle: true });
    assert.equal(astCheck.ok, true, `AST violation in ${name}: ${JSON.stringify(astCheck.violations)}`);
  }
}));

test('TC-RW-002: ANTIGRAVITY_REMOTE_WEB_PROFILE satisfies core HostProfile contract and browser serialization', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0014', () => {
  const res = validateHostProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);
  assert.equal(res.ok, true);
  assert.equal(ANTIGRAVITY_REMOTE_WEB_PROFILE.id, 'antigravity-remote-web');
  assert.deepEqual(ANTIGRAVITY_REMOTE_WEB_PROFILE.compatibleHostProfiles, ['antigravity-desktop']);
  assert.deepEqual(ANTIGRAVITY_REMOTE_WEB_PROFILE.supportedCapabilities, ['renderer']);
  assert.deepEqual(ANTIGRAVITY_REMOTE_WEB_PROFILE.allowedOrigins, [
    'https://antigravity.google.com',
    'https://antigravity.static.usercontent.goog',
  ]);

  const browserProfile = toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);
  const minimalBrowserProfile = toBrowserRemoteWebProfile({ id: 'minimal-rw', allowedOrigins: ['https://example.test'] });
  assert.deepEqual(minimalBrowserProfile.delegatedIframeSelectors, []);
  assert.equal(minimalBrowserProfile.settingsUi, null);
  const serialized = JSON.stringify(browserProfile);
  assert.equal(typeof serialized, 'string');
  assert.equal('resolvePaths' in browserProfile, false);
  assert.equal('resolveConfigScopes' in browserProfile, false);
}));

test('TC-RW-013: Remote Web kernel slimming removes host-settings-ui; bootRemoteWebHost enforces cross-world guard and reports failed addons once', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0015', async () => {
  const desktopKernelSrc = buildRendererKernelBundleSource({ includeHostSettingsUi: true });
  const remoteKernelSrc = buildRendererKernelBundleSource({ includeHostSettingsUi: false });
  assert.ok(
    desktopKernelSrc.length - remoteKernelSrc.length >= 55000,
    `Expected >= 55KB slimming savings, got ${desktopKernelSrc.length - remoteKernelSrc.length}`
  );
  assert.equal(remoteKernelSrc.includes('ah-sync-card'), false);
  assert.equal(remoteKernelSrc.includes('copy-extension-path'), false);
  const remoteAst = verifyRemoteBundleAst(remoteKernelSrc, { isHostBundle: true });
  assert.equal(remoteAst.ok, true, `Slimmed kernel AST failed: ${JSON.stringify(remoteAst.violations)}`);

  // Cross-world duplicate-boot guard + failed addon early drawer mount & single error entry
  const { doc, win: isolatedWin } = makeMockDom('https://antigravity.google.com/workspace');
  const mainWorldWin = {
    location: { href: 'https://antigravity.google.com/workspace', origin: 'https://antigravity.google.com' },
    addEventListener() {},
    removeEventListener() {},
  };

  const k1 = createRendererKernel(doc, isolatedWin);
  const boot1 = await bootRemoteWebHost({
    doc,
    win: isolatedWin,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: k1,
    packedAddons: [
      makeModuleBundleAddon(
        {
          pluginId: 'boom-addon',
          displayName: 'Boom Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          uiSlots: [],
        },
        () => {
          throw new Error('BOOM_IN_ADDON');
        }
      ),
    ],
  });
  assert.equal(boot1.ok, true);
  assert.equal(doc.documentElement.getAttribute(ACTIVE_HOST_ATTR), ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
  assert.equal(boot1.controller.getAddonStates()[0].status, 'failed');
  assert.equal(boot1.controller.getErrors().length, 1, 'Failed addon error must not be double-reported');
  assert.ok(boot1.controller.getErrors()[0].detail.includes('BOOM_IN_ADDON'));

  // Pill dot must reflect error state
  function findByClass(node, cls) {
    if (!node) return null;
    const c = typeof node.getAttribute === 'function' ? node.getAttribute('class') || '' : '';
    if (c.split(/\s+/).includes(cls)) return node;
    const kids = node.children || [];
    for (let i = 0; i < kids.length; i += 1) {
      const hit = findByClass(kids[i], cls);
      if (hit) return hit;
    }
    return null;
  }
  const dotEl = findByClass(boot1.controller.drawerUi.shadowRoot, 'rah-dot');
  assert.ok(dotEl, 'Drawer pill dot must be rendered');
  assert.ok(String(dotEl.getAttribute('class') || '').includes('has-error'));

  // Second boot sharing the same document must detect same-world peerCoexist duplicate boot via WeakMap registry
  const k2 = createRendererKernel(doc, mainWorldWin);
  const crossBoot = await bootRemoteWebHost({
    doc,
    win: mainWorldWin,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: k2,
    packedAddons: [],
  });
  assert.equal(crossBoot.ok, true);
  assert.equal(crossBoot.alreadyBooted, true);
  assert.equal(crossBoot.crossWorld, false);
  assert.equal(crossBoot.peerCoexist, true);
  assert.equal(crossBoot.controller, null);

  // Disposing first boot clears ACTIVE_HOST_ATTR and allows clean re-boot
  boot1.controller.dispose();
  assert.equal(doc.documentElement.getAttribute(ACTIVE_HOST_ATTR), null);

  const bootAfterDispose = await bootRemoteWebHost({
    doc,
    win: mainWorldWin,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: k2,
    packedAddons: [],
  });
  assert.equal(bootAfterDispose.ok, true);
  assert.equal(bootAfterDispose.alreadyBooted, false);
  bootAfterDispose.controller.dispose();
}));
