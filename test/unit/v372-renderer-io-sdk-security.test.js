'use strict';

/**
 * v3.7.2 Renderer IO, AddonContextV3, @extenra/sdk CLI & CI Hardening Regression Suite.
 *
 * Covers:
 * - browser-io.js: user activation guard, safe export filename/MIME allowlists, importText boundaries
 * - context-v3.js: ctx.updates (Desktop user-gesture enforcement, bridge & remote fallback, status listener),
 *   overlays/modals/escape stack, env/layout/remote-bridge, lifecycle timers/disposal, net/secrets/dom/config/settings
 * - packages/sdk/bin/ag-addon.js: Unified Acorn AST destructuring & parenthesized/template timer sinks,
 *   zero false positives on benign code, path containment boundaries, runSdkCli `--` & option-injection defense
 * - CI/Workflow hardening invariants: actions/checkout persist-credentials: false, minimal permissions, ADDON_DIR validation
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createTestHost } = require('../../packages/sdk/src');
const {
  sanitizeDownloadFilename,
  validateSafeExportFilename,
  validateSafeExportMime,
  hasActiveUserGesture,
  createBrowserIo,
} = require('../../src/runtime/renderer/browser-io');
const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
const { createEventBus } = require('../../src/runtime/renderer/event-bus');
const { createServiceBus } = require('../../src/runtime/renderer/service-bus');
const { createStyleManager } = require('../../src/runtime/renderer/style-manager');
const { createSlotManager } = require('../../src/runtime/renderer/slot-manager');
const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');
const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');
const { createRegionObserver } = require('../../src/runtime/renderer/region-observer');
const {
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  runSdkCli,
} = require('../../packages/sdk/bin/ag-addon');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeDom(opts = {}) {
  const th = createTestHost({ surface: opts.surface || 'desktop', ...opts });
  const { win, doc } = th;
  doc.hidden = false;
  doc.readyState = 'complete';
  if (!doc.documentElement) doc.documentElement = doc.body;
  return {
    th,
    doc,
    win,
    dispose() {
      if (th.disposePlugin) th.disposePlugin('__none__');
    },
  };
}

function buildDirectContextV3(overrides = {}) {
  const fake = createFakeDom({ surface: overrides.surface || 'desktop' });
  const { doc, win } = fake;
  const disposers = [];
  let disposed = false;
  const assertActive = () => {
    if (disposed) throw new Error('ERR_PLUGIN_DISPOSED');
  };
  const addDisposer = (fn) => {
    if (typeof fn === 'function') disposers.push(fn);
  };
  const disposeSelf = () => {
    if (disposed) return;
    disposed = true;
    while (disposers.length > 0) {
      const fn = disposers.pop();
      try {
        fn();
      } catch (disposeErr) { console.warn('[test-disposer]', disposeErr && disposeErr.message ? disposeErr.message : disposeErr); }
    }
  };
  const runSafe = (fn) => fn();
  const addManagedListener = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    const off = () => target.removeEventListener(type, fn, opts);
    addDisposer(off);
    return off;
  };

  const uiAnchors = overrides.uiAnchors || { 'active-composer': ['[data-testid="composer"]'] };
  const themeAndI18n = overrides.themeAndI18n || createThemeAndI18n(doc, win, { initialLocale: 'en', initialTheme: 'dark' });
  const storageV3 = overrides.storageV3 || createStorageV3(win, { storageKeyPrefix: 'test:v372:' });
  const eventBus = overrides.eventBus || createEventBus();
  const serviceBus = overrides.serviceBus !== undefined ? overrides.serviceBus : createServiceBus();
  const styleManager = overrides.styleManager || createStyleManager(doc);
  const slotManager = overrides.slotManager || createSlotManager(doc, { uiAnchors, styleManager });
  const surfaceGeometry = overrides.surfaceGeometry || createSurfaceGeometry(doc, win);
  const placementEngine = overrides.placementEngine || createPlacementEngine(doc, win, { surfaceGeometry });
  const toastManager = overrides.toastManager || createToastAndDialogManager(doc, win, { themeAndI18n });
  const statusItemRegistry = overrides.statusItemRegistry || createStatusItemRegistry(doc, win, { surface: overrides.surface || 'desktop' });
  const sectionActionRegistry =
    overrides.sectionActionRegistry !== undefined
      ? overrides.sectionActionRegistry
      : createSectionActionRegistry(doc, win, { surface: overrides.surface || 'desktop' });
  const settingsPageCoordinator = overrides.settingsPageCoordinator || createSettingsPageCoordinator();
  const regionObserver = overrides.regionObserver !== undefined ? overrides.regionObserver : createRegionObserver(doc, win);

  const pluginMeta = overrides.pluginMeta || {
    schemaVersion: 3,
    pluginId: 'v372-direct',
    displayName: 'v3.7.2 Direct Plugin',
    version: '1.2.3',
    trustLevel: 'trusted',
    capabilities: ['renderer', 'dom', 'storage', 'ui.overlay', 'ui.modal', 'ui.panel', 'ui.sectionActions'],
    entry: { rendererScript: 'index.js' },
    uiSlots: [{ slotId: 'active-composer', slot: 'active-composer', shadow: true }],
    permissions: {
      ui: { slots: ['status-bar'], overlay: true, modal: true, sectionActions: true, settingsPage: true },
      dom: { anchors: ['active-composer'], observe: true },
      storage: { namespace: 'v372-ns', maxBytes: 4096 },
      services: {
        provide: [{ name: 'v372-direct.svc', allowedCallers: ['*'] }],
        consume: ['v372-direct.svc'],
      },
      net: { httpsHosts: ['api.example.com'], localLoopback: [18910] },
      secrets: { maxKeys: 4, maxBytes: 1024, allowRead: true },
    },
  };

  const ctx = createAddonContextV3({
    doc,
    win,
    pluginMeta,
    surface: overrides.surface || 'desktop',
    hostVersion: overrides.hostVersion !== undefined ? overrides.hostVersion : '3.7.2',
    uiAnchors,
    hostBridge: overrides.hostBridge !== undefined ? overrides.hostBridge : null,
    extraNoTranslateAttributes: overrides.extraNoTranslateAttributes || ['data-custom-no-tr'],
    styleManager,
    slotManager,
    surfaceGeometry,
    placementEngine,
    regionObserver,
    themeAndI18n,
    toastManager,
    statusItemRegistry,
    sectionActionRegistry,
    settingsPageCoordinator,
    serviceBus,
    eventBus,
    storageV3,
    registerCommand: overrides.registerCommand || ((id, spec) => ({ id, spec, dispose() {} })),
    listCommands: overrides.listCommands || (() => []),
    invokeCommand: overrides.invokeCommand || ((id, arg) => ({ id, arg })),
    isElementInsideIgnored: overrides.isElementInsideIgnored || ((node) => Boolean(node && node._ignored)),
    readConfigScope: overrides.readConfigScope,
    writeConfigScope: overrides.writeConfigScope,
    refreshConfigScope: overrides.refreshConfigScope,
    invokeConfigAction: overrides.invokeConfigAction,
    listConfigBackups: overrides.listConfigBackups,
    restoreConfigBackup: overrides.restoreConfigBackup,
    hasConfigBridge: overrides.hasConfigBridge || false,
    frozenConfigScopes: overrides.frozenConfigScopes || Object.freeze([]),
    hasSettingsBridge: overrides.hasSettingsBridge || false,
    getSettings: overrides.getSettings,
    onSettingsChange: overrides.onSettingsChange,
    saveSettings: overrides.saveSettings,
    onSecretsChange: overrides.onSecretsChange,
    emitSecretsChange: overrides.emitSecretsChange,
    onUpdateStatusChange: overrides.onUpdateStatusChange,
    openHostBridgeDialog: overrides.openHostBridgeDialog,
    assertActive,
    addDisposer,
    disposeSelf,
    runSafe,
    addManagedListener,
  });

  return {
    ctx,
    doc,
    win,
    eventBus,
    themeAndI18n,
    serviceBus,
    dispose() {
      disposeSelf();
      fake.dispose();
    },
  };
}

// ============================================================================
// 1. browser-io.js: User Gesture, Filename/MIME Allowlists, Export & Import IO
// ============================================================================

test('TC-V372-BIO-01: hasActiveUserGesture verifies active, inactive, malformed, throwing, and missing userActivation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0050', () => {
  // Missing window / navigator / userActivation property -> non-browser fallback allows gracefully
  assert.equal(hasActiveUserGesture(null), true);
  assert.equal(hasActiveUserGesture(undefined), true);
  assert.equal(hasActiveUserGesture({}), true);
  assert.equal(hasActiveUserGesture({ navigator: null }), true);
  assert.equal(hasActiveUserGesture({ navigator: {} }), true);

  // Explicit active / inactive booleans
  assert.equal(hasActiveUserGesture({ navigator: { userActivation: { isActive: true } } }), true);
  assert.equal(hasActiveUserGesture({ navigator: { userActivation: { isActive: false } } }), false);

  // Fail closed when userActivation exists with non-object or non-boolean isActive
  assert.equal(hasActiveUserGesture({ navigator: { userActivation: null } }), false);
  assert.equal(hasActiveUserGesture({ navigator: { userActivation: undefined } }), false);
  assert.equal(hasActiveUserGesture({ navigator: { userActivation: 'true' } }), false);
  assert.equal(hasActiveUserGesture({ navigator: { userActivation: { isActive: 1 } } }), false);
  assert.equal(hasActiveUserGesture({ navigator: { userActivation: { isActive: 'true' } } }), false);

  // Fail closed when userActivation or isActive getter throws (spoofed / hostile descriptor)
  const throwingNav = {};
  Object.defineProperty(throwingNav, 'userActivation', {
    get() {
      throw new Error('SPOOFED_UA_GETTER');
    },
  });
  assert.equal(hasActiveUserGesture({ navigator: throwingNav }), false);

  const throwingIsActive = {};
  Object.defineProperty(throwingIsActive, 'isActive', {
    get() {
      throw new Error('SPOOFED_ISACTIVE_GETTER');
    },
  });
  assert.equal(hasActiveUserGesture({ navigator: { userActivation: throwingIsActive } }), false);
}));

test('TC-V372-BIO-02: validateSafeExportFilename & validateSafeExportMime enforce strict allowlists and reject dangerous targets', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0051', () => {
  // All allowlisted safe extensions pass (case-insensitive)
  const allowedExts = ['.json', '.txt', '.md', '.csv', '.log', '.yaml', '.yml', '.toml', '.ini', '.conf'];
  for (const ext of allowedExts) {
    const lower = validateSafeExportFilename(`report${ext}`);
    assert.deepEqual(lower, { ok: true, filename: `report${ext}` }, `expected safe ext ${ext}`);
    const upper = validateSafeExportFilename(`REPORT${ext.toUpperCase()}`);
    assert.deepEqual(upper, { ok: true, filename: `REPORT${ext.toUpperCase()}` }, `expected safe upper ext ${ext}`);
  }

  // Extensionless filenames append .txt (capped to 128 chars)
  assert.deepEqual(validateSafeExportFilename('backup-notes'), { ok: true, filename: 'backup-notes.txt' });
  assert.deepEqual(validateSafeExportFilename('.hidden'), { ok: true, filename: 'hidden.txt' });
  const longNoExt = validateSafeExportFilename('a'.repeat(140));
  assert.equal(longNoExt.ok, true);
  assert.equal(longNoExt.filename.length, 128);

  // Empty / non-string falls back to export.json
  assert.deepEqual(validateSafeExportFilename(''), { ok: true, filename: 'export.json' });
  assert.deepEqual(validateSafeExportFilename('   '), { ok: true, filename: 'export.json' });
  assert.deepEqual(validateSafeExportFilename(null), { ok: true, filename: 'export.json' });

  // Dangerous extensions MUST be rejected with ERR_UNSAFE_EXPORT_FILENAME
  const dangerousExts = ['.bat', '.cmd', '.ps1', '.exe', '.html', '.htm', '.svg', '.js', '.mjs', '.vbs', '.sh'];
  for (const ext of dangerousExts) {
    assert.deepEqual(
      validateSafeExportFilename(`payload${ext}`),
      { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' },
      `must reject ${ext}`
    );
    assert.deepEqual(
      validateSafeExportFilename(`PAYLOAD${ext.toUpperCase()}`),
      { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' },
      `must reject upper ${ext}`
    );
  }

  // Path traversal & control characters: traversal with disallowed target is rejected; safe base is neutralized with zero separators/controls
  assert.deepEqual(validateSafeExportFilename('../evil.bat'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
  assert.deepEqual(validateSafeExportFilename('../../etc/passwd'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
  assert.deepEqual(validateSafeExportFilename('..\\..\\run.ps1'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
  assert.deepEqual(validateSafeExportFilename('bad\x00name.exe'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
  assert.deepEqual(validateSafeExportFilename('line\r\n.html'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
  const travSafe = validateSafeExportFilename('../sub/data.json');
  assert.equal(travSafe.ok, true);
  assert.equal(travSafe.filename.includes('/'), false);
  assert.equal(travSafe.filename.includes('..'), false);
  const ctrlSafe = validateSafeExportFilename('note\x00\r\n.txt');
  assert.equal(ctrlSafe.ok, true);
  assert.equal(/[\x00-\x1f]/.test(ctrlSafe.filename), false);
  assert.equal(sanitizeDownloadFilename('...'), 'export.json');

  // Windows reserved device names (bare and with safe extensions) MUST be rejected
  for (const reserved of ['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'COM9', 'LPT1', 'LPT9', 'CON.txt', 'nul.json', 'aux.md', 'prn.csv']) {
    assert.deepEqual(
      validateSafeExportFilename(reserved),
      { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' },
      `must reject Windows reserved name ${reserved}`
    );
  }

  // MIME allowlist: empty defaults to text/plain;charset=utf-8; allowed MIMEs normalize parameters
  assert.deepEqual(validateSafeExportMime(''), { ok: true, mimeType: 'text/plain;charset=utf-8' });
  assert.deepEqual(validateSafeExportMime('   '), { ok: true, mimeType: 'text/plain;charset=utf-8' });
  assert.deepEqual(validateSafeExportMime(null), { ok: true, mimeType: 'text/plain;charset=utf-8' });

  const allowedMimes = [
    ['application/json', 'application/json;charset=utf-8'],
    ['application/json; charset=utf-8', 'application/json;charset=utf-8'],
    ['TEXT/PLAIN;charset=latin1', 'text/plain;charset=utf-8'],
    ['text/markdown', 'text/markdown;charset=utf-8'],
    ['text/csv; header=present', 'text/csv;charset=utf-8'],
    ['application/yaml', 'application/yaml;charset=utf-8'],
    ['application/x-yaml', 'application/x-yaml;charset=utf-8'],
    ['text/yaml', 'text/yaml;charset=utf-8'],
    ['application/toml', 'application/toml;charset=utf-8'],
  ];
  for (const [input, expected] of allowedMimes) {
    assert.deepEqual(validateSafeExportMime(input), { ok: true, mimeType: expected }, `must allow MIME ${input}`);
  }

  // Active / executable MIMEs MUST be rejected with ERR_UNSAFE_EXPORT_MIME
  const dangerousMimes = [
    'text/html',
    'text/html;charset=utf-8',
    'image/svg+xml',
    'application/javascript',
    'text/javascript',
    'application/xhtml+xml',
    'application/octet-stream',
  ];
  for (const mime of dangerousMimes) {
    assert.deepEqual(
      validateSafeExportMime(mime),
      { ok: false, reason: 'ERR_UNSAFE_EXPORT_MIME' },
      `must reject dangerous MIME ${mime}`
    );
  }
}));

test('TC-V372-BIO-03: exportText enforces user gesture, filename/MIME allowlists, and importText handles error & clamping boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0052', async () => {
  const fake = createFakeDom();
  const { doc, win } = fake;
  try {
    let userGestureActive = false;
    win.navigator = {
      userActivation: {
        get isActive() {
          return userGestureActive;
        },
      },
    };
    const createdBlobs = [];
    const revokedUrls = [];
    let clickedDownloads = [];
    win.Blob = class MockBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts && opts.type;
        createdBlobs.push(this);
      }
    };
    win.URL = {
      createObjectURL: () => `blob:v372-${createdBlobs.length}`,
      revokeObjectURL: (u) => revokedUrls.push(u),
    };

    const origCreateElement = doc.createElement.bind(doc);
    let importClickBehavior = 'ok';
    let lastInputEl = null;
    doc.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (tag === 'a') {
        el.click = () => {
          clickedDownloads.push({
            download: el.getAttribute('download'),
            href: el.getAttribute('href'),
            ignored: el.getAttribute('data-addon-host-ignore'),
          });
        };
      } else if (tag === 'input') {
        lastInputEl = el;
        el.click = () => {
          if (importClickBehavior === 'throw') {
            throw new Error('PICKER_CRASH');
          }
          if (importClickBehavior === 'exact-1024') {
            el.files = [{ name: 'exact.txt', size: 1024, text: async () => 'a'.repeat(1024) }];
            el.dispatchEvent({ type: 'change' });
          } else if (importClickBehavior === 'over-1024') {
            el.files = [{ name: 'over.txt', size: 1025, text: async () => 'a'.repeat(1025) }];
            el.dispatchEvent({ type: 'change' });
          } else if (importClickBehavior === 'nonstring-meta') {
            el.files = [{ name: 42, size: NaN, text: async () => null }];
            el.dispatchEvent({ type: 'change' });
          } else if (importClickBehavior === 'reader-nonstring') {
            el.files = [{ name: 'bin.txt', size: 3 }];
            el.dispatchEvent({ type: 'change' });
          }
        };
      }
      return el;
    };
    win.FileReader = class MockReader {
      readAsText() {
        this.result = null;
        this.onload && this.onload();
      }
    };

    const bio = createBrowserIo(doc, win);

    // 1. Without active user gesture -> rejected with ERR_FILE_EXPORT_USER_GESTURE_REQUIRED, no blob/click created
    const noGestureRes = await bio.exportText({ filename: 'cfg.json', content: '{}' });
    assert.equal(noGestureRes.ok, false);
    assert.equal(noGestureRes.reason, 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED');
    assert.equal(noGestureRes.diagnostic && noGestureRes.diagnostic.code, 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED');
    assert.equal(Object.isFrozen(noGestureRes.diagnostic), true);
    assert.equal(createdBlobs.length, 0);
    assert.equal(clickedDownloads.length, 0);

    // 2. With active user gesture -> unsafe filename & unsafe MIME are rejected before creating any Blob
    userGestureActive = true;
    const unsafeHtml = await bio.exportText({ filename: 'evil.html', content: '<script>1</script>', mimeType: 'text/plain' });
    assert.equal(unsafeHtml.ok, false);
    assert.equal(unsafeHtml.reason, 'ERR_UNSAFE_EXPORT_FILENAME');
    assert.equal(unsafeHtml.diagnostic && unsafeHtml.diagnostic.code, 'ERR_UNSAFE_EXPORT_FILENAME');
    const unsafeDos = await bio.exportText({ filename: 'CON.txt', content: 'x', mimeType: 'text/plain' });
    assert.equal(unsafeDos.ok, false);
    assert.equal(unsafeDos.reason, 'ERR_UNSAFE_EXPORT_FILENAME');
    const unsafeMimeHtml = await bio.exportText({ filename: 'safe.txt', content: 'x', mimeType: 'text/html' });
    assert.equal(unsafeMimeHtml.ok, false);
    assert.equal(unsafeMimeHtml.reason, 'ERR_UNSAFE_EXPORT_MIME');
    const unsafeMimeSvg = await bio.exportText({ filename: 'safe.txt', content: 'x', mimeType: 'image/svg+xml' });
    assert.equal(unsafeMimeSvg.ok, false);
    assert.equal(unsafeMimeSvg.reason, 'ERR_UNSAFE_EXPORT_MIME');
    assert.equal(createdBlobs.length, 0);

    // 3. With active gesture and safe inputs -> exports, appends .txt when extensionless, normalizes MIME, revokes URL
    const extlessRes = await bio.exportText({ filename: 'my-log', content: 'line1', mimeType: '' });
    assert.deepEqual(extlessRes, { ok: true, filename: 'my-log.txt', reason: null });
    assert.equal(createdBlobs[0].type, 'text/plain;charset=utf-8');
    assert.equal(clickedDownloads[0].download, 'my-log.txt');
    assert.equal(clickedDownloads[0].ignored, 'true');
    assert.deepEqual(revokedUrls, []);
    const revokeDeadline = Date.now() + 2500;
    while (revokedUrls.length === 0 && Date.now() < revokeDeadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.deepEqual(revokedUrls, ['blob:v372-1']);

    // Default arguments exportText()
    const defRes = await bio.exportText();
    assert.deepEqual(defRes, { ok: true, filename: 'export.json', reason: null });

    // 4. importText click throw -> ERR_FILE_IMPORT_FAILED
    importClickBehavior = 'throw';
    const impThrow = await bio.importText({ accept: '   ' });
    assert.equal(impThrow.ok, false);
    assert.equal(impThrow.cancelled, false);
    assert.equal(impThrow.reason, 'ERR_FILE_IMPORT_FAILED');
    assert.equal(impThrow.diagnostic && impThrow.diagnostic.code, 'ERR_FILE_IMPORT_FAILED');

    // 5. importText maxBytes lower clamp to 1024 bytes
    importClickBehavior = 'exact-1024';
    const ok1024 = await bio.importText({ maxBytes: 100 });
    assert.equal(ok1024.ok, true);
    assert.equal(ok1024.size, 1024);
    assert.equal(ok1024.text.length, 1024);

    importClickBehavior = 'over-1024';
    const over1024 = await bio.importText({ maxBytes: 100 });
    assert.equal(over1024.ok, false);
    assert.equal(over1024.reason, 'ERR_FILE_TOO_LARGE');

    // 6. importText non-string file metadata & post-settlement duplicate cancel + FileReader non-string result
    importClickBehavior = 'nonstring-meta';
    const metaRes = await bio.importText({ maxBytes: -5 });
    assert.deepEqual(metaRes, { ok: true, cancelled: false, name: '', size: 0, text: '', reason: null });
    lastInputEl.dispatchEvent({ type: 'cancel' });

    importClickBehavior = 'reader-nonstring';
    const readerRes = await bio.importText();
    assert.deepEqual(readerRes, { ok: true, cancelled: false, name: 'bin.txt', size: 3, text: '', reason: null });

    // 7. estimateUtf8Length primordial calculation when TextEncoder is absent
    const SavedTextEncoder = globalThis.TextEncoder;
    globalThis.TextEncoder = undefined;
    try {
      const noEncRes = await bio.writeClipboardText('한'.repeat(100000)); // 100000 * 3 = 300000 > 262144
      assert.equal(noEncRes.reason, 'ERR_CLIPBOARD_TEXT_TOO_LARGE');
    } finally {
      globalThis.TextEncoder = SavedTextEncoder;
    }
  } finally {
    fake.dispose();
  }
}));

// ============================================================================
// 2. context-v3.js: ctx.updates (Desktop Gesture & Fallback) + Uncovered Paths
// ============================================================================

test('TC-V372-CTX-01: ctx.updates enforces user gesture on Desktop requestUpdate and covers getStatus, check, onStatusChange, and Remote Web fallback', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0053', async () => {
  let userGestureActive = false;
  let statusCalls = 0;
  let checkCalls = 0;
  let requestCalls = 0;
  let statusReturn = {
    ok: true,
    supported: true,
    pluginId: 'v372-direct',
    currentVersion: '1.2.3',
    latestVersion: '1.3.0',
    updateAvailable: true,
  };
  let checkReturn = {
    ok: true,
    supported: true,
    pluginId: 'v372-direct',
    updateAvailable: true,
    latestVersion: '1.3.0',
  };
  let requestReturn = {
    ok: true,
    supported: true,
    applied: true,
    pluginId: 'v372-direct',
    targetVersion: '1.3.0',
  };
  const statusListeners = new Set();

  const desk = buildDirectContextV3({
    surface: 'desktop',
    hostVersion: '3.7.2',
    hostBridge: {
      getPluginUpdateStatus: async (pid) => {
        statusCalls += 1;
        assert.equal(pid, 'v372-direct');
        if (statusReturn instanceof Error) throw statusReturn;
        return statusReturn;
      },
      checkPluginUpdate: async (pid) => {
        checkCalls += 1;
        assert.equal(pid, 'v372-direct');
        if (checkReturn instanceof Error) throw checkReturn;
        return checkReturn;
      },
      requestPluginUpdate: async (pid) => {
        requestCalls += 1;
        assert.equal(pid, 'v372-direct');
        if (requestReturn instanceof Error) throw requestReturn;
        return requestReturn;
      },
    },
    onUpdateStatusChange: (cb) => {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
  });

  try {
    desk.win.navigator = {
      userActivation: {
        get isActive() {
          return userGestureActive;
        },
      },
    };

    // 1. Desktop requestUpdate MUST fail closed without active user gesture (and MUST NOT call hostBridge)
    const blockedRes = await desk.ctx.updates.requestUpdate();
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.supported, true);
    assert.equal(blockedRes.applied, false);
    assert.equal(blockedRes.pluginId, 'v372-direct');
    assert.equal(blockedRes.reason, 'ERR_UPDATE_USER_GESTURE_REQUIRED');
    assert.equal(blockedRes.diagnostic && blockedRes.diagnostic.code, 'ERR_UPDATE_USER_GESTURE_REQUIRED');
    assert.equal(Object.isFrozen(blockedRes), true);
    assert.equal(Object.isFrozen(blockedRes.diagnostic), true);
    assert.equal(requestCalls, 0);

    // 2. Desktop requestUpdate succeeds via hostBridge once user gesture is active
    userGestureActive = true;
    const appliedRes = await desk.ctx.updates.requestUpdate();
    assert.deepEqual(appliedRes, {
      ok: true,
      supported: true,
      applied: true,
      pluginId: 'v372-direct',
      targetVersion: '1.3.0',
    });
    assert.equal(Object.isFrozen(appliedRes), true);
    assert.equal(requestCalls, 1);

    // 3. Desktop getStatus & check normal responses
    const stOk = await desk.ctx.updates.getStatus();
    assert.equal(stOk.ok, true);
    assert.equal(stOk.updateAvailable, true);
    assert.equal(stOk.latestVersion, '1.3.0');
    assert.equal(Object.isFrozen(stOk), true);
    assert.equal(statusCalls, 1);

    const chkOk = await desk.ctx.updates.check();
    assert.equal(chkOk.ok, true);
    assert.equal(chkOk.updateAvailable, true);
    assert.equal(Object.isFrozen(chkOk), true);
    assert.equal(checkCalls, 1);

    // 4. Bridge returns null/non-object -> normalized failure payloads
    statusReturn = null;
    const stNull = await desk.ctx.updates.getStatus();
    assert.equal(stNull.ok, false);
    assert.equal(stNull.supported, true);
    assert.equal(stNull.pluginId, 'v372-direct');
    assert.equal(stNull.currentVersion, '1.2.3');
    assert.equal(stNull.latestVersion, '1.2.3');
    assert.equal(stNull.updateAvailable, false);
    assert.equal(stNull.reason, 'ERR_UPDATE_STATUS_FAILED');
    assert.equal(stNull.diagnostic && stNull.diagnostic.code, 'ERR_UPDATE_STATUS_FAILED');

    checkReturn = null;
    const chkNull = await desk.ctx.updates.check();
    assert.equal(chkNull.ok, false);
    assert.equal(chkNull.supported, true);
    assert.equal(chkNull.pluginId, 'v372-direct');
    assert.equal(chkNull.updateAvailable, false);
    assert.equal(chkNull.reason, 'ERR_UPDATE_CHECK_FAILED');
    assert.equal(chkNull.diagnostic && chkNull.diagnostic.code, 'ERR_UPDATE_CHECK_FAILED');

    requestReturn = null;
    const reqNull = await desk.ctx.updates.requestUpdate();
    assert.equal(reqNull.ok, false);
    assert.equal(reqNull.supported, true);
    assert.equal(reqNull.applied, false);
    assert.equal(reqNull.pluginId, 'v372-direct');
    assert.equal(reqNull.reason, 'ERR_PLUGIN_UPDATE_FAILED');
    assert.equal(reqNull.diagnostic && reqNull.diagnostic.code, 'ERR_PLUGIN_UPDATE_FAILED');

    // 5. Bridge rejection propagates cleanly
    statusReturn = new Error('IPC_UPDATE_DOWN');
    await assert.rejects(() => desk.ctx.updates.getStatus(), /IPC_UPDATE_DOWN/);

    // 6. onStatusChange validation, delivery, and unsubscribe
    assert.throws(() => desk.ctx.updates.onStatusChange('not-a-fn'), /ERR_INVALID_UPDATE_LISTENER/);
    const received = [];
    const unsub = desk.ctx.updates.onStatusChange((ev) => received.push(ev));
    for (const fn of statusListeners) fn({ pluginId: 'v372-direct', updateAvailable: true });
    assert.equal(received.length, 1);
    unsub();
    for (const fn of statusListeners) fn({ pluginId: 'v372-direct', updateAvailable: false });
    assert.equal(received.length, 1);
  } finally {
    desk.dispose();
  }

  // 7. Remote Web & missing-bridge Desktop fallback -> ERR_UPDATE_DESKTOP_ONLY + no-op onStatusChange
  const rem = buildDirectContextV3({
    surface: 'remote-web',
    hostVersion: '',
    hostBridge: null,
    onUpdateStatusChange: null,
  });
  try {
    rem.win.navigator = { userActivation: { isActive: false } };
    const remStatus = await rem.ctx.updates.getStatus();
    assert.equal(remStatus.ok, true);
    assert.equal(remStatus.supported, false);
    assert.equal(remStatus.reason, 'ERR_UPDATE_DESKTOP_ONLY');
    assert.equal(remStatus.host.currentVersion, require('../../package.json').version);
    assert.equal(Object.isFrozen(remStatus.host), true);

    const remCheck = await rem.ctx.updates.check();
    assert.equal(remCheck.ok, false);
    assert.equal(remCheck.supported, false);
    assert.equal(remCheck.pluginId, 'v372-direct');
    assert.equal(remCheck.updateAvailable, false);
    assert.equal(remCheck.reason, 'ERR_UPDATE_DESKTOP_ONLY');
    assert.equal(remCheck.diagnostic && remCheck.diagnostic.code, 'ERR_UPDATE_DESKTOP_ONLY');

    const remReq = await rem.ctx.updates.requestUpdate();
    assert.equal(remReq.ok, false);
    assert.equal(remReq.supported, false);
    assert.equal(remReq.applied, false);
    assert.equal(remReq.pluginId, 'v372-direct');
    assert.equal(remReq.reason, 'ERR_UPDATE_DESKTOP_ONLY');
    assert.equal(remReq.diagnostic && remReq.diagnostic.code, 'ERR_UPDATE_DESKTOP_ONLY');

    const noopUnsub = rem.ctx.updates.onStatusChange(() => {});
    assert.equal(typeof noopUnsub, 'function');
    noopUnsub();
  } finally {
    rem.dispose();
  }

  // Desktop with active gesture but missing bridge update methods also falls back to ERR_UPDATE_DESKTOP_ONLY
  const deskNoBridge = buildDirectContextV3({
    surface: 'desktop',
    hostBridge: {
      secretsSet: async () => ({ ok: true }),
      secretsHas: async () => ({ ok: true, exists: false }),
      secretsDelete: async () => ({ ok: true, deleted: false }),
      secretsList: async () => ({ ok: true, keys: [] }),
    },
  });
  try {
    deskNoBridge.win.navigator = { userActivation: { isActive: true } };
    assert.equal(deskNoBridge.ctx.secrets.getPersistenceMode(), 'os-encrypted');
    assert.equal((await deskNoBridge.ctx.updates.requestUpdate()).reason, 'ERR_UPDATE_DESKTOP_ONLY');
  } finally {
    deskNoBridge.dispose();
  }
}));

test('TC-V372-CTX-02: context-v3 overlays (modal/panel/popup), escape stack, outside click, locale title, and Tier-3 styles', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0054', async () => {
  const envObj = buildDirectContextV3({
    extraNoTranslateAttributes: ['data-custom-no-tr'],
  });
  const { ctx, doc, win, themeAndI18n } = envObj;
  try {
    // 1. Focus restoration target & Desktop secretsPersistence === 'os-encrypted' & missing openHostBridgeDialog
    assert.equal(ctx.ui.openHostBridgeDialog().reason, 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE');
    let focusRestored = 0;
    const prevInput = doc.createElement('button');
    prevInput.focus = () => {
      focusRestored += 1;
    };
    doc.activeElement = prevInput;

    // 2. Open Tier-3 modal (no tree) with dynamic getTitle
    let modalClosedCount = 0;
    const modal = ctx.ui.openModal({
      getTitle: () => (themeAndI18n.getSnapshot().locale === 'ko' ? '모달 제목' : 'Modal Title'),
      onClose: () => {
        modalClosedCount += 1;
      },
    });
    assert.equal(modal.kind, 'modal');
    assert.ok(modal.bodyEl, 'Tier-3 canvas modal exposes bodyEl');
    assert.equal(modal.element.getAttribute('data-addon-host-modal-dialog'), '1');
    assert.equal(modal.element.getAttribute('data-custom-no-tr'), 'true');
    assert.equal(modal.getState(), null);
    assert.equal(modal.getElementById('missing'), null);
    assert.throws(() => modal.update({}, {}), /ERR_OVERLAY_NOT_SCHEMA_DRIVEN/);
    assert.ok(modal.getPlacement());
    assert.ok(modal.reposition());

    // Ensure modal backdrop style was injected once into head/documentElement
    const backdropStyles = (doc.head || doc.documentElement).querySelectorAll('[data-addon-host-v3-backdrop="1"]');
    assert.equal(backdropStyles.length, 1);

    // Locale change updates dynamic modal title; explicit setTitle also works
    themeAndI18n.setLocale('ko');
    modal.setTitle('Explicit Title');

    // 3. Open second overlay (panel) on top of modal to test LIFO escape stack & non-top close shifting
    const anchorBtn = doc.createElement('button');
    doc.body.appendChild(anchorBtn);
    let panelClosed = 0;
    const panel = ctx.ui.openPanel({
      title: 'Side Panel',
      placement: { zone: 'drawer', anchorEl: anchorBtn },
      closeOnOutsideClick: true,
      onClose: () => {
        panelClosed += 1;
      },
    });
    assert.equal(panel.kind, 'panel');

    // Push 2 escape handlers, remove the first via disposer, and test throwing handler + untrusted Escape
    const escLog = [];
    const removeFirst = panel.pushEscapeHandler(() => {
      escLog.push('first');
      return true;
    });
    panel.pushEscapeHandler(() => {
      escLog.push('throwing');
      throw new Error('ESC_HANDLER_ERR');
    });
    removeFirst();
    // Untrusted Escape must be ignored
    win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: false, preventDefault() {}, stopImmediatePropagation() {} });
    assert.deepEqual(escLog, []);
    // Trusted Escape pops and executes throwing handler without closing panel
    win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true, preventDefault() {}, stopImmediatePropagation() {} });
    assert.deepEqual(escLog, ['throwing']);
    assert.equal(panelClosed, 0);

    // Close modal (non-top in v3EscapeStack) first -> tests removeFromEscapeStack index shifting + focus restore
    assert.equal(modal.close(), true);
    assert.equal(modal.close(), false); // idempotent
    assert.equal(modalClosedCount, 1);
    assert.equal(focusRestored, 1);

    // Pointerdown inside panel or on anchorEl does NOT close panel; pointerdown outside DOES close it
    doc.dispatchEvent({ type: 'pointerdown', target: panel.element, isTrusted: true, composedPath: () => [panel.element] });
    assert.equal(panelClosed, 0);
    doc.dispatchEvent({ type: 'pointerdown', target: anchorBtn, isTrusted: true, composedPath: () => [anchorBtn] });
    assert.equal(panelClosed, 0);
    const outsideEl = doc.createElement('div');
    doc.dispatchEvent({ type: 'pointerdown', target: outsideEl, isTrusted: true, composedPath: () => [outsideEl] });
    assert.equal(panelClosed, 1);

    // 4. Open a second modal and trigger native dialog `cancel` event
    let cancelPrevented = false;
    let modal2Closed = 0;
    const modal2 = ctx.ui.openModal({
      title: 'Cancel Test',
      onClose: () => {
        modal2Closed += 1;
      },
    });
    modal2.element.dispatchEvent({
      type: 'cancel',
      isTrusted: true,
      preventDefault() {
        cancelPrevented = true;
      },
    });
    assert.equal(cancelPrevented, true);
    assert.equal(modal2Closed, 1);

    // 5. createStyleElementSafe, injectStyle, removeStyle, surface bounds helpers
    const safeStyleEl = ctx.ui.createStyleElementSafe('.box { color: red; }');
    assert.equal(safeStyleEl.tagName, 'STYLE');
    assert.equal(safeStyleEl.getAttribute('data-addon-host-owner'), 'v372-direct');
    assert.throws(() => ctx.ui.createStyleElementSafe('@import url("https://evil.example/a.css");'), /ERR_UNSAFE_CSS/);

    const injectedStyle = ctx.ui.injectStyle('s1', '.a { display: block; }');
    assert.ok(injectedStyle);
    assert.equal(injectedStyle.tagName, 'STYLE');
    assert.equal(ctx.ui.removeStyle('s1'), true);
    assert.ok(ctx.ui.getSurfaceBounds());
    assert.ok(ctx.ui.getActiveSurface());
    assert.ok(Array.isArray(ctx.ui.listSurfaces()));

    // 6. Tier-1 UI wrappers: showToast, prompt, invokeCommand, registerSettingsPage
    const toastHandle = ctx.ui.showToast({ message: 'Saved', variant: 'success', durationMs: 10 });
    assert.ok(toastHandle);
    toastHandle.dismiss && toastHandle.dismiss();
    assert.deepEqual(ctx.ui.invokeCommand('my.cmd', 42), { id: 'my.cmd', arg: 42 });
    const spHandle = ctx.ui.registerSettingsPage({ id: 'pg-1', title: 'Page 1', render: () => {} });
    assert.ok(spHandle);
    spHandle.dispose();

    const closedShadowRoots = new WeakMap();
    const origCreateElForPrompt = doc.createElement.bind(doc);
    doc.createElement = (tag) => {
      const el = origCreateElForPrompt(tag);
      if (el && typeof el.attachShadow === 'function') {
        const origAttachShadow = el.attachShadow.bind(el);
        el.attachShadow = (init) => {
          const sr = origAttachShadow(init);
          closedShadowRoots.set(el, sr);
          return sr;
        };
      }
      return el;
    };
    const promptP = ctx.ui.prompt({ title: 'Name', message: 'Enter name', defaultValue: 'abc' });
    doc.createElement = origCreateElForPrompt;
    const dialogs = doc.body.querySelectorAll('dialog');
    const promptDlg = dialogs[dialogs.length - 1];
    assert.equal(promptDlg.firstChild.shadowRoot, null, 'Prompt dialog shadowRoot must be closed');
    const pSr = closedShadowRoots.get(promptDlg.firstChild) || promptDlg.shadowRoot || promptDlg;
    const pOk = pSr.querySelector('[data-ag-dialog-confirm="1"]');
    pOk.dispatchEvent({ type: 'click', isTrusted: true, stopPropagation() {} });
    assert.equal(await promptP, 'abc');

    // 7. Open an overlay + active timeout + active interval and verify dispose() cleans all of them up
    let disposedOverlayClosed = 0;
    let leakedTimerFired = 0;
    ctx.ui.openPopup({
      title: 'Cleanup Popup',
      onClose: () => {
        disposedOverlayClosed += 1;
      },
    });
    ctx.lifecycle.setTimeout(() => {
      leakedTimerFired += 1;
    }, 5000);
    let intervalTicks = 0;
    const liveInterval = ctx.lifecycle.setInterval(() => {
      intervalTicks += 1;
    }, 5);
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(intervalTicks >= 1, 'setInterval callback must execute before disposal');
    assert.ok(liveInterval !== null);
    envObj.dispose();
    assert.equal(disposedOverlayClosed, 1);
    assert.equal(leakedTimerFired, 0);
  } finally {
    envObj.dispose();
  }
}));

test('TC-V372-CTX-03: context-v3 covers env/layout/remote-bridge, events, services, files, net rejection, secrets, dom, configBridge, settingsBridge, and guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0055', async () => {
  let remoteBridgeConnected = true;
  let throwBridgeStatus = false;
  const secretStore = new Map([['apiKey', 'sk-secret-1']]);
  let savedSettings = { theme: 'dark' };
  const settingsListeners = new Set();
  const configCalls = [];

  const envObj = buildDirectContextV3({
    surface: 'remote-web',
    hostBridge: {
      getRemoteBridgeStatus: () => {
        if (throwBridgeStatus) throw new Error('STATUS_BOOM');
        return { connected: remoteBridgeConnected, baseUrl: remoteBridgeConnected ? 'https://bridge.local' : null };
      },
      netFetch: async (_pid, targetUrl) => {
        if (String(targetUrl).includes('/reject')) {
          throw new Error('NET_TRANSPORT_FAIL');
        }
        return { ok: true, status: 200, bodyText: '{"ok":true}' };
      },
      abortNetFetch: async () => ({ ok: true }),
      secretsSet: async (_pid, k, v) => {
        secretStore.set(k, v);
        return { ok: true, key: k };
      },
      secretsHas: async (_pid, k) => ({ ok: true, exists: secretStore.has(k) }),
      secretsDelete: async (_pid, k) => ({ ok: true, deleted: secretStore.delete(k) }),
      secretsList: async () => ({ ok: true, keys: Array.from(secretStore.keys()) }),
      secretsGet: async (_pid, k) => ({ ok: true, exists: secretStore.has(k), value: secretStore.get(k) }),
    },
    hasConfigBridge: true,
    frozenConfigScopes: Object.freeze([{ scopeId: 'cfg:main', access: 'rw' }]),
    readConfigScope: async (s) => {
      configCalls.push(['read', s]);
      return { ok: true, data: { a: 1 } };
    },
    writeConfigScope: async (s, d) => {
      configCalls.push(['write', s, d]);
      return { ok: true };
    },
    refreshConfigScope: async (s) => {
      configCalls.push(['refresh', s]);
      return { ok: true };
    },
    invokeConfigAction: async (s, a, p) => {
      configCalls.push(['action', s, a, p]);
      return { ok: true };
    },
    listConfigBackups: async (s) => {
      configCalls.push(['backups', s]);
      return { ok: true, backups: [] };
    },
    restoreConfigBackup: async (s, o) => {
      configCalls.push(['restore', s, o]);
      return { ok: true };
    },
    hasSettingsBridge: true,
    getSettings: () => savedSettings,
    onSettingsChange: (cb) => {
      settingsListeners.add(cb);
      return () => settingsListeners.delete(cb);
    },
    saveSettings: async (next) => {
      savedSettings = next;
      for (const cb of settingsListeners) cb(next);
      return { ok: true };
    },
  });

  const { ctx, doc, win, eventBus } = envObj;
  try {
    // 1. env.layoutMode breakpoints & capabilities getters
    win.innerWidth = 480;
    assert.equal(ctx.env.layoutMode, 'mobile');
    win.innerWidth = 900;
    assert.equal(ctx.env.layoutMode, 'compact');
    win.innerWidth = 1440;
    assert.equal(ctx.env.layoutMode, 'desktop');
    win.innerWidth = Number.NaN;
    assert.equal(ctx.env.layoutMode, 'desktop');

    assert.equal(ctx.env.capabilities.hasRemoteHostBridge, true);
    assert.equal(ctx.env.capabilities.hasLocalLoopback, true);
    assert.equal(ctx.env.capabilities.secretsPersistence, 'remote-bridge');
    assert.equal(ctx.secrets.getPersistenceMode(), 'remote-bridge');

    remoteBridgeConnected = false;
    assert.equal(ctx.env.capabilities.hasRemoteHostBridge, false);
    assert.equal(ctx.env.capabilities.hasLocalLoopback, false);
    assert.equal(ctx.env.capabilities.secretsPersistence, 'session-memory');

    throwBridgeStatus = true;
    assert.deepEqual(ctx.env.getRemoteBridgeState(), { available: true, connected: false, baseUrl: null });
    assert.equal(ctx.env.capabilities.hasRemoteHostBridge, false);
    throwBridgeStatus = false;

    // env.onRemoteBridgeChange validation & event emission
    assert.throws(() => ctx.env.onRemoteBridgeChange(null), /ERR_INVALID_REMOTE_BRIDGE_LISTENER/);
    const bridgeEvs = [];
    const unsubRb = ctx.env.onRemoteBridgeChange((ev) => bridgeEvs.push(ev));
    eventBus.emit('__host__', 'host:remote-bridge-changed', { connected: true, baseUrl: 'https://b.local' });
    assert.deepEqual(bridgeEvs, [{ available: true, connected: true, baseUrl: 'https://b.local' }]);
    unsubRb();

    // 2. events.on / once / emit
    const receivedEvs = [];
    const unsubEv = ctx.events.on('custom:ping', (p) => receivedEvs.push(['on', p]));
    ctx.events.once('custom:ping', (p) => receivedEvs.push(['once', p]));
    ctx.events.emit('custom:ping', 1);
    ctx.events.emit('custom:ping', 2);
    unsubEv();
    assert.deepEqual(receivedEvs, [['on', 1], ['once', 1], ['on', 2]]);

    // 3. services.provide / list / call
    ctx.services.provide('v372-direct.svc', { add: (a, b) => a + b });
    assert.equal(ctx.services.list().some((s) => s.name === 'v372-direct.svc'), true);
    assert.equal(await ctx.services.call('v372-direct.svc', 'add', 2, 3), 5);

    // 4. files.exportText / importText delegation via context-v3
    win.navigator = { userActivation: { isActive: false } };
    assert.equal((await ctx.files.exportText({ filename: 'a.json', content: '{}' })).reason, 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED');
    const origCreateEl = doc.createElement.bind(doc);
    doc.createElement = (tag) => {
      const el = origCreateEl(tag);
      if (tag === 'input') {
        el.click = () => el.dispatchEvent({ type: 'cancel' });
      }
      return el;
    };
    assert.equal((await ctx.files.importText()).reason, 'ERR_FILE_IMPORT_CANCELLED');
    doc.createElement = origCreateEl;

    // 5. net.fetch with AbortSignal when hostBridge.netFetch rejects before abort (lines 1314-1318)
    const ac = new AbortController();
    await assert.rejects(() => ctx.net.fetch('https://api.example.com/reject', { signal: ac.signal }), /NET_TRANSPORT_FAIL/);
    const okWithSig = await ctx.net.fetch('https://api.example.com/ok', { signal: new AbortController().signal });
    assert.equal(okWithSig.ok, true);

    // 6. secrets.has / keys / get
    assert.equal(await ctx.secrets.has('apiKey'), true);
    assert.equal(await ctx.secrets.has('missing'), false);
    assert.deepEqual(await ctx.secrets.keys(), ['apiKey']);
    assert.equal(await ctx.secrets.get('apiKey'), 'sk-secret-1');
    assert.equal(await ctx.secrets.get('missing'), undefined);

    // 7. dom methods (observeRegion, observeMutations, queryAnchor empty/miss, isElementInsideIgnored, mountSlot/unmountSlot)
    const regHandle = ctx.dom.observeRegion('[data-testid="composer"]', () => {});
    assert.ok(regHandle);
    regHandle.disconnect();
    const mutHandle = ctx.dom.observeMutations(doc.body, () => {});
    assert.ok(mutHandle);
    mutHandle.disconnect();
    assert.equal(ctx.dom.queryAnchor(''), null);
    assert.equal(ctx.dom.queryAnchor('active-composer'), null); // element not in DOM yet
    const composerAnchor = doc.createElement('div');
    composerAnchor.setAttribute('data-testid', 'composer');
    doc.body.appendChild(composerAnchor);
    assert.equal(ctx.dom.queryAnchor('active-composer'), composerAnchor);
    assert.equal(ctx.dom.isElementInsideIgnored({ _ignored: true }), true);
    const slotEl = ctx.dom.mountSlot('active-composer');
    assert.ok(slotEl);
    assert.equal(ctx.dom.unmountSlot('active-composer'), true);

    // 8. configBridge read / write / refresh / invokeAction / listBackups / restoreBackup
    assert.equal((await ctx.configBridge.read('cfg:main')).ok, true);
    assert.equal((await ctx.configBridge.write('cfg:main', { a: 2 })).ok, true);
    assert.equal((await ctx.configBridge.refresh('cfg:main')).ok, true);
    assert.equal((await ctx.configBridge.invokeAction('cfg:main', 'reload', {})).ok, true);
    assert.equal((await ctx.configBridge.listBackups('cfg:main')).ok, true);
    assert.equal((await ctx.configBridge.restoreBackup('cfg:main', { backupFileName: 'b1' })).ok, true);
    assert.equal(configCalls.length, 6);

    // 9. settingsBridge aliases
    assert.deepEqual(ctx.settingsBridge.get(), { theme: 'dark' });
    assert.deepEqual(ctx.settingsBridge.getSettings(), { theme: 'dark' });
    assert.deepEqual(ctx.settingsBridge.getSnapshot(), { theme: 'dark' });
    const settingEvs = [];
    const off1 = ctx.settingsBridge.onChange((s) => settingEvs.push(['onChange', s]));
    const off2 = ctx.settingsBridge.onSettingsChange((s) => settingEvs.push(['onSettingsChange', s]));
    const off3 = ctx.settingsBridge.onDidChange((s) => settingEvs.push(['onDidChange', s]));
    await ctx.settingsBridge.saveSettings({ theme: 'light' });
    await ctx.settingsBridge.save({ theme: 'system' });
    off1();
    off2();
    off3();
    assert.equal(settingEvs.length, 6);
    assert.deepEqual(ctx.settingsBridge.get(), { theme: 'system' });

    // 10. lifecycle guards & disposableStore post-dispose object disposables + onDispose
    assert.throws(() => ctx.lifecycle.onVisibilityChange(null), /ERR_INVALID_VISIBILITY_LISTENER/);
    assert.throws(() => ctx.lifecycle.setTimeout('bad', 10), /ERR_INVALID_TIMER_CALLBACK/);
    assert.throws(() => ctx.lifecycle.setInterval('bad', 10), /ERR_INVALID_TIMER_CALLBACK/);

    const store = ctx.lifecycle.createDisposableStore();
    store.dispose();
    let postDisposeCalls = 0;
    store.add({ dispose: () => { postDisposeCalls += 1; } });
    store.add({ unregister: () => { postDisposeCalls += 1; } });
    assert.equal(postDisposeCalls, 2);

    let onDisposeRan = 0;
    ctx.lifecycle.onDispose(() => {
      onDisposeRan += 1;
    });
    envObj.dispose();
    assert.equal(onDisposeRan, 1);
  } finally {
    envObj.dispose();
  }

  // 11. Minimal / forbidden edge-case context: sectionActions forbidden, missing sectionActionRegistry, minimal serviceBus & regionObserver, whenDomReady without addEventListener
  const forbiddenEnv = buildDirectContextV3({
    pluginMeta: {
      schemaVersion: 3,
      pluginId: 'v372-min',
      displayName: 'Min',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer', 'dom'],
      permissions: { ui: { sectionActions: false }, dom: { anchors: ['active-composer'] } },
    },
    sectionActionRegistry: null,
    serviceBus: { has: () => true, list: () => [], provide: () => ({ dispose() {} }), call: () => null },
    regionObserver: {},
  });
  try {
    assert.equal(forbiddenEnv.ctx.env.capabilities.secretsPersistence, 'none');
    assert.throws(() => forbiddenEnv.ctx.ui.registerSectionAction({ id: 'a' }), /ERR_UI_SECTION_ACTIONS_FORBIDDEN/);
    const noOpSvcUnsub = forbiddenEnv.ctx.services.onDidChange('x', () => {});
    noOpSvcUnsub();
    assert.equal(await forbiddenEnv.ctx.services.whenReady('x'), true);

    const fallbackMut = forbiddenEnv.ctx.dom.observeMutations(null, () => {});
    assert.deepEqual(fallbackMut.takeRecords(), []);
    assert.equal(fallbackMut.pauseWhile(() => 'ok'), 'ok');
    assert.equal(fallbackMut.pauseWhile(null), undefined);
    fallbackMut.disconnect();

    forbiddenEnv.doc.readyState = 'loading';
    forbiddenEnv.doc.addEventListener = null;
    assert.equal(await forbiddenEnv.ctx.lifecycle.whenDomReady(), true);
  } finally {
    forbiddenEnv.dispose();
  }

  // Allowed sectionActions but missing registry -> ERR_SECTION_ACTIONS_UNAVAILABLE
  const noRegEnv = buildDirectContextV3({ sectionActionRegistry: null });
  try {
    assert.throws(() => noRegEnv.ctx.ui.registerSectionAction({ id: 'a' }), /ERR_SECTION_ACTIONS_UNAVAILABLE/);
  } finally {
    noRegEnv.dispose();
  }
}));

// ============================================================================
// 3. packages/sdk/bin/ag-addon.js: Unified Acorn AST Scanner + CLI Option Guard
// ============================================================================

test('TC-V372-SDK-01: Unified Acorn AST scanner detects destructured sinks, parenthesized/template timer strings, and produce zero false positives on benign code', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0056', () => {
  // 1. Destructured & timer bypass payloads caught by unified Acorn AST scanner
  const bothScannersReject = [
    'const { eval: e } = globalThis; e("1+1");',
    'const { Function: F } = window; new F("return 1")();',
    'let { Worker: W } = globalThis;',
    '({ eval: e } = globalThis);',
    'for (const { eval: e } of [globalThis]) { e("1"); }',
    'const { a: {}, eval: e } = globalThis;',
    'window.setTimeout(("alert(1)"), 0);',
    'setInterval((("x")), 10);',
    'setTimeout((0, "alert(1)"), 0);',
    'setTimeout(("noop", "alert(1)"), 0);',
    'setTimeout(`alert(1)`, 0);',
    'window.setInterval(`tick ${n}`, 50);',
    'setTimeout("a" + "b", 0);',
    'obj["constructor"]("return 1")();',
    'obj["constructor"]`alert(1)`;',
    'document["createElement"]("script");',
    'el["setAttribute"]("onclick", "alert(1)");',
  ];
  for (const code of bothScannersReject) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, false, `Acorn AST MUST reject: ${code}`);
    assert.ok(astRes.violations.length > 0);
  }

  // 2. AST ObjectPattern catches nested destructuring and computed/string destructuring keys
  const astObjectPatternPayloads = [
    'const { globalThis: { eval: ev } } = obj; ev("1+1");',
    'const { ["eval"]: e } = globalThis;',
    'const { "Function": F } = window;',
    'const { innerHTML: ih } = elProto;',
    'const { constructor: C } = obj;',
  ];
  for (const code of astObjectPatternPayloads) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, false, `Acorn AST MUST reject destructuring sink: ${code}`);
    assert.ok(astRes.violations.some((v) => /destructuring|dynamic code|HTML sink/i.test(v)));
  }

  // 3. Acorn AST scanner syntax edge cases: regex after keyword, division, escaped template, dynamic bracket, syntax errors
  const astSafeEdgeCases = [
    'function f(a, b) { const r = a / b; const m = `ok\\n\\x41`; const v = obj[dynKey]; return /abc/g.test(m) ? r : v; }',
    'export const value = 42;',
  ];
  for (const code of astSafeEdgeCases) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `AST must accept safe code: ${code}`);
  }

  const syntaxErrorCases = [
    'const s = `unterminated',
    'const r = /unterminated',
    'const x = (1 + 2;',
    'const y = );',
    '/* unterminated block comment',
  ];
  for (const bad of syntaxErrorCases) {
    assert.equal(scanUnsafeSinksAst(bad).ok, false, `AST must reject syntax error: ${bad}`);
  }

  // 4. Benign code MUST produce ZERO false positives in the Acorn AST scanner
  const benignCases = [
    'setTimeout(() => { console.log("ok"); }, 0);',
    'setInterval(onTick, 1000);',
    'const { evaluate: e, label } = obj; e(label);',
    'const cfg = { eval: 1, Function: "label", innerHTML: false };',
    'const el = document.createElement("div"); el.setAttribute("data-safe", "1");',
  ];
  for (const code of benignCases) {
    const res = scanUnsafeSinksAst(code);
    assert.equal(res.ok, true, `AST false positive on: ${code}`);
    assert.deepEqual(res.violations, [], `AST violations on: ${code}`);
    assert.deepEqual(res.diagnostics, [], `AST diagnostics on: ${code}`);
    assert.equal(res.policyVersion, 1);
  }
}));

test('TC-V372-SDK-02: runSdkCli handles `--` separator, blocks option-like directory injection, and exercises init/check/dev/build/pack & path containment errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0057', () => {
  const tmpDir = makeTmpDir('extenra-v372-cli-');
  try {
    // 1. Help & unknown commands
    const helpDefault = runSdkCli([]);
    assert.equal(helpDefault.ok, true);
    assert.match(helpDefault.usage, /ag-addon/);
    assert.equal(runSdkCli(['--help']).ok, true);
    assert.equal(runSdkCli(['-h']).ok, true);

    const unknown = runSdkCli(['audit']);
    assert.equal(unknown.ok, false);
    assert.match(unknown.errors[0], /Unknown command: audit/);

    // 2. Leading `-` option injection MUST be rejected both with and without `--`
    for (const argv of [
      ['check', '--evil'],
      ['pack', '-rf'],
      ['check', '--', '--evil'],
      ['pack', '--', '-p'],
      ['init', '--', '-bad-dir', 'valid-id'],
    ]) {
      const res = runSdkCli(argv);
      assert.equal(res.ok, false, `must reject option-like dir: ${argv.join(' ')}`);
      assert.match(res.errors[0], /Unsafe option-like directory argument/);
    }

    // 3. Full lifecycle via runSdkCli with `--` separator: init -> check -> dev -> build -> pack
    const addonDir = path.join(tmpDir, 'safe-addon');
    const initRes = runSdkCli(['init', '--', addonDir, 'v372-demo']);
    assert.equal(initRes.ok, true);
    assert.equal(initRes.command, 'init');
    assert.equal(initRes.pluginId, 'v372-demo');

    const checkRes = runSdkCli(['check', '--', addonDir]);
    assert.equal(checkRes.ok, true);
    assert.equal(checkRes.command, 'check');
    assert.match(checkRes.rendererBundleSha256, /^[0-9a-f]{64}$/);

    const devRes = runSdkCli(['dev', '--', addonDir]);
    assert.equal(devRes.ok, true);
    assert.equal(devRes.command, 'dev');
    assert.equal(devRes.watchReady, true);

    const buildRes = runSdkCli(['build', '--', addonDir]);
    assert.equal(buildRes.ok, true);
    assert.equal(buildRes.command, 'build');

    const packRes = runSdkCli(['pack', '--', addonDir]);
    assert.equal(packRes.ok, true);
    assert.equal(packRes.command, 'pack');
    assert.match(packRes.rendererBundleSha256, /^[0-9a-f]{64}$/);
    const sums = fs.readFileSync(path.join(addonDir, 'dist', 'SHA256SUMS.txt'), 'utf8');
    const actualIndexSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(addonDir, 'dist', 'src', 'index.js')))
      .digest('hex');
    const actualManifestSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(addonDir, 'dist', 'addon-manifest.json')))
      .digest('hex');
    assert.ok(sums.includes(`${actualIndexSha}  src/index.js`));
    assert.ok(sums.includes(`${actualManifestSha}  addon-manifest.json`));

    // 4. resolveContainedRelativePath error branches
    assert.equal(resolveContainedRelativePath(addonDir, '').ok, false);
    assert.equal(resolveContainedRelativePath(path.join(tmpDir, 'does-not-exist'), 'src/index.js').ok, false);
    assert.equal(resolveContainedRelativePath(path.join(addonDir, 'addon-manifest.json'), 'child.js').ok, false);
    assert.equal(resolveContainedRelativePath(addonDir, 'addon-manifest.json/nested.js').ok, false);
    assert.equal(resolveContainedRelativePath(addonDir, 'src/missing.js', { mustExist: true }).ok, false);
    assert.equal(resolveContainedRelativePath(addonDir, 'src', { mustExist: true }).ok, false);

    // 5. cmdCheck error branches: missing manifest, invalid JSON, bad schema/pluginId, unsafe sink, missing mainHookScript
    const emptyDir = path.join(tmpDir, 'empty');
    fs.mkdirSync(emptyDir, { recursive: true });
    assert.equal(cmdCheck(emptyDir).ok, false);

    const badJsonDir = path.join(tmpDir, 'bad-json');
    fs.mkdirSync(badJsonDir, { recursive: true });
    fs.writeFileSync(path.join(badJsonDir, 'addon-manifest.json'), '{not-valid-json', 'utf8');
    const badJsonRes = cmdCheck(badJsonDir);
    assert.equal(badJsonRes.ok, false);
    assert.match(badJsonRes.errors[0], /ERR_MANIFEST_INVALID_JSON/);

    const invalidFieldsDir = path.join(tmpDir, 'bad-fields');
    fs.mkdirSync(path.join(invalidFieldsDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(invalidFieldsDir, 'src', 'index.js'), 'const { eval: e } = globalThis; e("1");\n', 'utf8');
    fs.writeFileSync(
      path.join(invalidFieldsDir, 'addon-manifest.json'),
      JSON.stringify({
        schemaVersion: 2,
        pluginId: 'BAD ID!',
        entry: {
          rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
          mainHookScript: 'hooks/missing-hook.js',
        },
      }),
      'utf8'
    );
    const badFieldsRes = cmdCheck(invalidFieldsDir);
    assert.equal(badFieldsRes.ok, false);
    assert.ok(badFieldsRes.errors.some((e) => /schemaVersion: 4/.test(e)));
    assert.ok(badFieldsRes.errors.some((e) => /Invalid pluginId/.test(e)));
    assert.ok(badFieldsRes.errors.some((e) => /Unsafe DOM\/eval sink/.test(e)));
    assert.ok(badFieldsRes.errors.some((e) => /Missing mainHookScript/.test(e)));

    // 6. cmdBuildOrPack rejects when `dist` is a non-directory file
    const fileDistAddon = path.join(tmpDir, 'file-dist-addon');
    assert.equal(cmdInit(fileDistAddon, 'file-dist').ok, true);
    fs.writeFileSync(path.join(fileDistAddon, 'dist'), 'not-a-dir', 'utf8');
    const fileDistRes = cmdBuildOrPack(fileDistAddon, 'pack');
    assert.equal(fileDistRes.ok, false);
    assert.match(fileDistRes.errors[0], /Refusing to replace non-directory or symlink dist target/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

// ============================================================================
// 4. CI / Workflow & SDK Template Hardening Invariants
// ============================================================================

function extractCheckoutBlocks(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(\s*)(?:-\s+)?uses:\s*actions\/checkout@([^\s#]+)/);
    if (!match) continue;
    const isDashLine = /^\s*-\s+uses:/.test(lines[i]);
    const propIndent = isDashLine ? match[1].length + 2 : match[1].length;
    const ref = match[2];
    const body = [lines[i]];
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      if (!line.trim() || line.trim().startsWith('#')) {
        body.push(line);
        continue;
      }
      const indent = line.match(/^(\s*)/)[1].length;
      if (indent < propIndent || (indent <= propIndent && /^\s*-\s+/.test(line))) {
        break;
      }
      body.push(line);
    }
    blocks.push({ ref, text: body.join('\n') });
  }
  return blocks;
}

test('TC-V372-CI-01: ci.yml, sonarqube.yml, and addon-release.yml enforce persist-credentials: false, minimal permissions, and safe ADDON_DIR handling', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0058', () => {
  const workflowFiles = [
    path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'),
    path.join(REPO_ROOT, '.github', 'workflows', 'sonarqube.yml'),
    path.join(REPO_ROOT, 'packages', 'sdk', 'templates', 'addon-release.yml'),
  ];

  for (const wfPath of workflowFiles) {
    const rel = path.relative(REPO_ROOT, wfPath);
    const content = fs.readFileSync(wfPath, 'utf8');

    // 1. Every actions/checkout step MUST be pinned to a 40-char commit SHA and set persist-credentials: false
    const checkouts = extractCheckoutBlocks(content);
    assert.ok(checkouts.length >= 1, `${rel} must contain at least one actions/checkout step`);
    for (const blk of checkouts) {
      assert.match(blk.ref, /^[0-9a-f]{40}$/, `${rel} actions/checkout must pin 40-char SHA (got ${blk.ref})`);
      assert.match(
        blk.text,
        /\bwith:\s*[\s\S]*\bpersist-credentials:\s*false\b/,
        `${rel} actions/checkout MUST set persist-credentials: false`
      );
    }

    // 2. Top-level permissions block MUST explicitly restrict to contents: read (never write-all / contents: write)
    assert.match(
      content,
      /^permissions:\r?\n\s+contents:\s*read\b/m,
      `${rel} MUST define top-level permissions with contents: read`
    );
    assert.doesNotMatch(content, /\bwrite-all\b/, `${rel} must not grant write-all permissions`);
    assert.doesNotMatch(content, /\bcontents:\s*write\b/, `${rel} must not grant contents: write`);
  }

  // 3. addon-release.yml MUST validate $ADDON_DIR against leading `-` and `..` and pass `-- "$ADDON_DIR"`
  const templateContent = fs.readFileSync(
    path.join(REPO_ROOT, 'packages', 'sdk', 'templates', 'addon-release.yml'),
    'utf8'
  );
  assert.match(templateContent, /ADDON_DIR:\s*\$\{\{\s*inputs\.addon-dir\s*\}\}/);
  assert.match(templateContent, /case\s+"\$ADDON_DIR"\s+in[\s\S]*-\*\|\/\*\|[\s\S]*exit\s+1/);
  assert.match(templateContent, /case\s+"\$ADDON_DIR"\s+in[\s\S]*\.\.\|\.\.\/\*[\s\S]*exit\s+1/);
  assert.match(templateContent, /case\s+"\$ADDON_DIR"\s+in[\s\S]*\*\\\*\*\|[\s\S]*exit\s+1/);
  assert.match(templateContent, /npm\s+exec\s+--no\s+--\s+extenra-addon\s+check\s+--\s+"\$ADDON_DIR"/);
  assert.match(templateContent, /npm\s+exec\s+--no\s+--\s+extenra-addon\s+pack\s+--\s+"\$ADDON_DIR"/);
  // Ensure run: block does not directly interpolate ${{ inputs.addon-dir }}
  const runMatch = templateContent.match(/run:\s*\|([\s\S]*?)(?:\r?\n\s*-\s+name:|\r?\n\s*-\s+uses:|$)/);
  assert.ok(runMatch, 'addon-release.yml must have a run: | block');
  assert.doesNotMatch(runMatch[1], /\$\{\{\s*inputs\.addon-dir\s*\}\}/, 'run: block must not interpolate inputs.addon-dir directly');
}));
