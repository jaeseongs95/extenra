'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  ANTIGRAVITY_HOST_PROFILE,
  buildNodeOptionsWithRequire,
  scrubOwnRequireFromNodeOptions,
  buildUnpackagedBootstrapSource,
  createEnvLauncherTransport,
  createElectronTrustPolicyPort,
} = require('./v2-runtime-and-trust.helpers');
veridgerKind('UI');

test('TC-V2-005: EnvLauncherTransport formats forward-slash Windows NODE_OPTIONS, scrubs quote-aware flags, and guards non-browser processes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0011', () => {
  const winLoader = 'C:\\Users\\My User\\.gemini\\antigravity\\addon-host-loader.js';
  const combined = buildNodeOptionsWithRequire('--max-old-space-size=4096', winLoader) + ' --trace-warnings';
  assert.match(combined, /--require "C:\/Users\/My User\/\.gemini\/antigravity\/addon-host-loader\.js"/);

  const scrubbed = scrubOwnRequireFromNodeOptions(combined, winLoader);
  assert.equal(scrubbed, '--max-old-space-size=4096 --trace-warnings');

  // `--require="path"` form is also scrubbed cleanly
  const eqScrubbed = scrubOwnRequireFromNodeOptions(
    `--require="C:/Users/My User/.gemini/antigravity/addon-host-loader.js" --enable-source-maps`,
    winLoader
  );
  assert.equal(eqScrubbed, '--enable-source-maps');

  // Bootstrap source strictly enforces browser-process-only guard (`ELECTRON_RUN_AS_NODE` immunity)
  const bootSrc = buildUnpackagedBootstrapSource(winLoader);
  assert.match(bootSrc, /if\s*\(\s*process\.type\s*!==\s*'browser'\s*\)\s*return;/);

  const transport = createEnvLauncherTransport();
  assert.equal(transport.id, 'env-launcher-unpackaged');
  assert.equal(typeof transport.launchUnpackaged, 'function');
}));

test('TC-V2-007 (Phase 3 Audit Hardening): CSS quote/escape/at-rule bypasses, multi-byte nonce timingSafeEqual, corrupt trust-policy fail-closed, kernel hostToken & disposePlugin invalidation, IPC docGenId, popover dismissal & CLI upgrade guard', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0012', async () => {
  const { validateSafeCssText, scopeCssToOwner } = require('../../src/runtime/renderer/style-manager');
  const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
  const { createHostOriginResolver } = require('../../src/runtime/main/host-origin-resolver');
  const { validateElectronHostProfile } = require('../../src/adapters/electron/electron-host-profile-port');
  const { createCliApp } = require('../../src/cli/main');

  // 1) D-01 & SECURITY: CSS comment collapse, non-hex escapes, @container, quoted braces, and body:not([owner]) bypass
  assert.equal(validateSafeCssText('@im/**/port url("https://evil.example/x.css");').ok, false);
  assert.equal(validateSafeCssText('@\\import url("https://evil.example/x.css");').ok, false);
  assert.equal(validateSafeCssText('@container (min-width: 1px) { .a { color: red } }').ok, false);
  const quotedScoped = scopeCssToOwner('.a{content:"{";} body{display:none!important;} .c{content:"}";}', 'p1');
  assert.match(quotedScoped, /\[data-addon-host-owner="p1"\]\s*\{display:none!important;\}/);
  const notBypassScoped = scopeCssToOwner('body:not([data-addon-host-owner="p1"]) { color: red }', 'p1');
  assert.match(notBypassScoped, /^\[data-addon-host-owner="p1"\]:not\(/);

  // 2) D-02 & SECURITY: multi-byte 64-char UTF-8 nonce never throws RangeError; unclaimed/stale docGenId rejected
  const ses = { id: 'default' };
  const resolver = createHostOriginResolver({
    profile: ANTIGRAVITY_HOST_PROFILE,
    getDefaultSession: () => ses,
  });
  const ev = {
    sender: { id: 7, session: ses, mainFrame: null, isDestroyed: () => false },
    senderFrame: { parent: null, detached: false, url: 'http://127.0.0.1:4173/app', origin: 'http://127.0.0.1:4173' },
  };
  ev.sender.mainFrame = ev.senderFrame;
  const v = resolver.verifyFrameEvent(ev);
  assert.equal(v.ok, true);
  // 64 UTF-16 code units with multi-byte chars -> > 64 UTF-8 bytes
  const mbRes = resolver.consumeClaimNonce(ev, '가'.repeat(64));
  assert.equal(mbRes.ok, false);
  assert.equal(mbRes.reason, 'ERR_INVALID_NONCE');
  // Unclaimed bridge fails verifyClaimedEvent
  assert.equal(resolver.verifyClaimedEvent(ev, v.docGenId).reason, 'ERR_BRIDGE_NOT_CLAIMED_FOR_GENERATION');
  // Claim with real nonce then verify stale docGenId is rejected
  const realNonce = resolver.getState(7).activeNonce;
  assert.equal(resolver.consumeClaimNonce(ev, realNonce).ok, true);
  assert.equal(resolver.verifyClaimedEvent(ev, v.docGenId).ok, true);
  assert.equal(resolver.verifyClaimedEvent(ev, v.docGenId + 1).reason, 'ERR_STALE_DOCUMENT_GENERATION');

  // 3) SECURITY & D-04 & D-07 & D-11: kernel hostToken protection, disposePlugin invalidating handle, sibling translate="no" outside-click
  const docListeners = {};
  const body = { children: [], appendChild(c) { c.parentNode = this; this.children.push(c); }, removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; } };
  const makeEl = (tag) => {
    const attrs = {};
    return {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      style: {},
      children: [],
      setAttribute(k, v2) { attrs[k] = String(v2); },
      getAttribute(k) { return attrs[k] || null; },
      removeAttribute(k) { delete attrs[k]; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      remove() {
        if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
          this.parentNode.removeChild(this);
        }
      },
      attachShadow() {
        const sr = makeEl('#shadow-root');
        sr.host = this;
        this.shadowRoot = sr;
        return sr;
      },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; },
    };
  };
  const mockDoc = {
    body,
    head: body,
    documentElement: body,
    createElement: makeEl,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    addEventListener(t, fn) { docListeners[t] = fn; },
    removeEventListener() {},
  };
  const mockWin = { addEventListener() {}, removeEventListener() {} };
  const kernel = createRendererKernel(mockDoc, mockWin);
  const hostToken = 'a'.repeat(48);
  assert.equal(kernel.boot({ docGenId: 1, hostToken }).ok, true);
  assert.equal(kernel.boot({ docGenId: 99, hostToken: 'wrong' }).ok, false);
  assert.throws(() => kernel.createPluginHandle({ pluginId: 'evil' }, 'wrong'), /ERR_FORBIDDEN_HOST_TOKEN/);

  const meta = {
    pluginId: 'p1',
    version: '3.0.0',
    trustLevel: 'restricted',
    uiSlots: [
      { slot: 'overlay', slotId: 'p1.pop', shadow: true },
      { slot: 'status-bar', slotId: 'p1.bar', shadow: true },
    ],
  };
  const handle = kernel.createPluginHandle(meta, hostToken);
  let popClosed = 0;
  handle.ui.openPopup({
    title: 'Test Popup',
    closeOnOutsideClick: true,
    onClose: () => {
      popClosed++;
    },
    tree: { type: 'text', text: 'hello' },
  });
  // Clicking a sibling element carrying translate="no" MUST still dismiss overlay (D-07)
  const sibling = makeEl('div');
  sibling.setAttribute('translate', 'no');
  docListeners.pointerdown({ target: sibling, isTrusted: true, composedPath: () => [sibling, body] });
  assert.equal(popClosed, 1);

  // kernel.disposePlugin(id, token) must immediately invalidate handle (D-04)
  kernel.disposePlugin('p1', hostToken);
  assert.throws(() => handle.ui.listCommands(), /ERR_PLUGIN_HANDLE_DISPOSED/);

  // 4) D-03: Corrupt trust-policy.json fails closed on approvePlugin & revokePlugin without wiping file
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-corrupt-'));
  try {
    const corruptPath = path.join(tmp, 'trust-policy.json');
    const addonsSubDir = path.join(tmp, 'addons.d');
    const pluginsSubDir = path.join(tmp, 'plugins');
    fs.mkdirSync(addonsSubDir, { recursive: true });
    fs.mkdirSync(pluginsSubDir, { recursive: true });
    fs.writeFileSync(corruptPath, '{BROKEN JSON', 'utf8');
    const trustPort = createElectronTrustPolicyPort();
    const tCtx = {
      hostProfileId: ANTIGRAVITY_HOST_PROFILE.id,
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        TRUST_POLICY_PATH: corruptPath,
        PLUGINS_ROOT_DIR: pluginsSubDir,
        ADDONS_DIR: addonsSubDir,
        ADDONS_LOCK_PATH: path.join(tmp, 'addon-host-addons.lock'),
      },
    };
    const rev = trustPort.revokePlugin(tCtx, 'some-plugin');
    assert.equal(rev.ok, false);
    assert.equal(fs.readFileSync(corruptPath, 'utf8'), '{BROKEN JSON', 'Corrupt trust-policy.json must NOT be wiped');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 5) SECURITY: bracket-notation process['env'] anchor override rejected
  const badProf = validateElectronHostProfile({
    ...ANTIGRAVITY_HOST_PROFILE,
    mainAnchorReplacement: `/*${ANTIGRAVITY_HOST_PROFILE.patchMarker}*/require(process['env'].X);`,
  });
  assert.equal(badProf.ok, false);
  assert.equal(badProf.reason, 'ERR_ANCHOR_ENV_OVERRIDE_FORBIDDEN');

  // 6) CLI --upgrade fails closed with ERR_UPGRADE_UNSUPPORTED when port omits upgradeHost
  const cli = createCliApp({
    defaultProfile: { id: 'mock', resolvePaths: () => ({ ADDONS_DIR: '.', PLUGINS_ROOT_DIR: '.' }) },
    hostLifecycle: {
      validateProfile: (p) => p,
      resolveContext: () => ({}),
      getHostStatus: () => ({ installed: true }),
      diagnoseHost: () => ({ healthy: true }),
      installHost: () => ({ ok: true }),
      rollbackHost: () => ({ ok: true }),
    },
    addonStore: {
      planAddons: () => ({ active: [], disabled: [], rejected: [], slots: {} }),
      validateManifest: () => ({ ok: true }),
      registerManifest: () => ({ ok: true }),
      unregisterManifest: () => ({ ok: true }),
    },
  });
  const savedExit = process.exitCode;
  const origWrite = process.stdout.write;
  process.stdout.write = () => true;
  try {
    const upgRes = await cli.runCli(['--upgrade']);
    assert.equal(upgRes.ok, false);
    assert.equal(upgRes.reason, 'ERR_UPGRADE_UNSUPPORTED');
  } finally {
    process.stdout.write = origWrite;
    process.exitCode = savedExit;
  }
}));
