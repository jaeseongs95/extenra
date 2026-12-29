'use strict';

/**
 * Real Electron Chromium E2E test for Remote Web security and accessibility invariants:
 *  - Cross-origin iframe embedding of remote-lan-server landing HTML is BLOCKED by frame-ancestors 'none' / X-Frame-Options: DENY.
 *  - Remote Drawer modal focus trap keeps trusted Tab/Shift+Tab inside the dialog when hidden tab panes are present.
 *  - .rah-badge.err computed contrast (alpha-composited over .rah-pill and page bg) is >= 4.5:1 on BOTH light #ffffff and dark #0d1117 pages.
 *  - Drawer CSS applies word-break: keep-all and overflow-wrap: break-word, :host color-scheme: dark,
 *    ALL .rah-net-input elements (including Bridge tab) have border contrast >= 3:1 and spellcheck="false",
 *    <summary class="rah-net-title"> height >= 24px, and long Korean+URL .rah-action-btn text stays within button bounds.
 *  - Cross-realm about:blank iframe promise-safe blocks all 10 poisoned built-in prototypes.
 *  - host-settings-ui, ui-schema-renderer, and toast-manager real Chromium checks:
 *    closed shadow isolation, attribution badge protection, light-theme active nav contrast >= 4.5:1,
 *    IME composition preservation on refresh(), stale port error removal, toggle/range contrast & height,
 *    and list update() focus preservation.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { CI_ELECTRON_FLAGS } = require('./electron-flags.cjs');

function execFileAsync(bin, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, opts, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve(stdout);
    });
  });
}

const { SHADOW_MODES } = require('../../src/core/domain-enums');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const {
  buildDistRemote,
  buildRemoteRuntimeBundleSource,
  buildExtensionContentScriptSource,
} = require('../../scripts/build-remote');
const { collectRemoteWebAddons } = require('../../src/adapters/remote-web/addon-collector');
const { startRemoteLanServer } = require('../../src/adapters/remote-web/remote-lan-server');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('E2E');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

let ELECTRON_BIN = null;
try {
  ELECTRON_BIN = require('electron');
} catch {
  ELECTRON_BIN = null;
}

function buildRendererModuleBundleSource(entryRelPaths) {
  const modules = new Map();
  const collect = (relPosix) => {
    const normalized = relPosix.endsWith('.js') ? relPosix : `${relPosix}.js`;
    if (modules.has(normalized)) return;
    const abs = path.join(REPO_ROOT, ...normalized.split('/'));
    const src = fs.readFileSync(abs, 'utf8');
    modules.set(normalized, src);
    const re = /require\(['"](\.[^'"]+)['"]\)/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const targetAbs = path.resolve(path.dirname(abs), m[1].endsWith('.js') ? m[1] : `${m[1]}.js`);
      const targetRel = path.relative(REPO_ROOT, targetAbs).replace(/\\/g, '/');
      collect(targetRel);
    }
  };
  for (const entry of entryRelPaths) {
    collect(entry);
  }
  const entries = [];
  for (const [id, src] of modules.entries()) {
    entries.push(
      `${JSON.stringify(id)}: function(module, exports, require) {\n${src}\n}`
    );
  }
  return `(function() {
  const __mods = {\n${entries.join(',\n')}\n  };
  const __cache = Object.create(null);
  function __resolve(fromId, reqId) {
    const baseParts = fromId.split('/').slice(0, -1);
    const relParts = reqId.split('/');
    for (const part of relParts) {
      if (!part || part === '.') continue;
      if (part === '..') baseParts.pop();
      else baseParts.push(part);
    }
    const joined = baseParts.join('/');
    return joined.endsWith('.js') ? joined : joined + '.js';
  }
  function __load(id) {
    if (__cache[id]) return __cache[id].exports;
    const fn = __mods[id];
    if (!fn) throw new Error('MISSING_MOD:' + id);
    const mod = { exports: {} };
    __cache[id] = mod;
    fn(mod, mod.exports, (reqId) => __load(__resolve(id, reqId)));
    return mod.exports;
  }
  return __load;
})()`;
}

test(
  'v6.0.5 (Real Chromium): clickjacking blocked, modal focus trap holds Tab, contrast/targets/wrapping/color-scheme on light & dark, and all Bridge .rah-net-input verified',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-E2E-0008', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-E2E-0010'], async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v605-e2e-'));
    let lanSrv = null;
    let attackerSrv = null;
    try {
      attackerSrv = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (req.url === '/frame-test') {
          res.end('<!doctype html><html><body><iframe id="target" src="' + lanSrv.installUrl + '"></iframe></body></html>');
          return;
        }
        const bg = req.url === '/dark' ? '#0d1117' : '#ffffff';
        res.end('<!doctype html><html><body style="margin:0;background:' + bg + ';"><h1>Host</h1></body></html>');
      });
      await new Promise((r) => attackerSrv.listen(0, '127.0.0.1', r));
      const attackerBase = 'http://127.0.0.1:' + attackerSrv.address().port;
      const localProfile = {
        ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
        allowedOrigins: [attackerBase],
      };

      const pluginsRoot = path.join(tmpDir, 'plugins');
      const addonsDir = path.join(tmpDir, 'addons.d');
      const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
      const distRemoteDir = path.join(tmpDir, 'dist-remote');
      fs.mkdirSync(addonsDir, { recursive: true });

      const errAddonDir = path.join(pluginsRoot, 'badge-err-addon');
      fs.mkdirSync(path.join(errAddonDir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(errAddonDir, 'src', 'index.js'),
        `'use strict';
module.exports = function activate(ctx) {
  ctx.ui.registerSettingsPage({ id: 'hidden-tab-btn', title: 'Hidden Tab', schema: { type: 'text', text: 'Hidden' } });
  throw new Error('V605_INTENTIONAL_BADGE_ERR');
};
`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(addonsDir, 'badge-err-addon.json'),
        JSON.stringify({
          schemaVersion: 4,
          pluginId: 'badge-err-addon',
          displayName: 'Badge Error Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
          capabilities: ['renderer'],
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          permissions: {
            net: { userApprovedHttps: true },
          },
          uiSlots: [],
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 10,
        }),
        'utf8'
      );

      const actionAddonDir = path.join(pluginsRoot, 'long-action-addon');
      fs.mkdirSync(path.join(actionAddonDir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(actionAddonDir, 'src', 'index.js'),
        `'use strict';
module.exports = function activate(ctx) {
  ctx.ui.registerCommand('long-action', {
    label: '아주긴한글동작버튼이름입니다정상줄바꿈확인용 https://example.com/very/long/path/without/breaks/1234567890',
    run() {},
  });
};
`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(addonsDir, 'long-action-addon.json'),
        JSON.stringify({
          schemaVersion: 4,
          pluginId: 'long-action-addon',
          displayName: 'Long Action Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
          capabilities: ['renderer'],
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          permissions: {
            net: { userApprovedHttps: true },
          },
          uiSlots: [],
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 20,
        }),
        'utf8'
      );
      fs.writeFileSync(trustPolicyPath, JSON.stringify({ approvedPlugins: {} }), 'utf8');

      const built = buildDistRemote({
        targetDir: distRemoteDir,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        addonsDir,
        pluginsRootDir: pluginsRoot,
        configJsonPath: null,
        trustPolicyPath,
        settingsDataDir: tmpDir,
        drawerShadowMode: SHADOW_MODES.OPEN,
        allowLoopbackHttp: true,
        hostVersion: '6.0.5',
      });
      assert.equal(built.ok, true);

      const liveCol = collectRemoteWebAddons({
        profile: localProfile,
        addonsDir,
        pluginsRootDir: pluginsRoot,
        trustPolicyPath,
        settingsDataDir: tmpDir,
        hostVersion: '6.0.5',
      });
      const liveRuntime = buildRemoteRuntimeBundleSource({
        profile: localProfile,
        packedAddons: liveCol.addons,
        drawerShadowMode: SHADOW_MODES.OPEN,
        allowLoopbackHttp: true,
      });
      const contentScriptPath = path.join(tmpDir, 'live-content-script.js');
      fs.writeFileSync(contentScriptPath, buildExtensionContentScriptSource(liveRuntime), 'utf8');

      lanSrv = await startRemoteLanServer({
        distDir: distRemoteDir,
        bindHost: '127.0.0.1',
        port: 0,
      });

      const runnerPath = path.join(tmpDir, 'v605-chromium-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');

const LANDING_URL = ${JSON.stringify(lanSrv.installUrl)};
const ATTACKER_BASE = ${JSON.stringify(attackerBase)};
const CONTENT_SCRIPT = fs.readFileSync(${JSON.stringify(contentScriptPath)}, 'utf8');

function sendCdpTab(wc, shift) {
  const modifiers = shift ? 8 : 0;
  return wc.debugger.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
    nativeVirtualKeyCode: 9,
    modifiers,
  }).then(() => wc.debugger.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
    nativeVirtualKeyCode: 9,
    modifiers,
  }));
}

async function sendCdpClick(wc, pt) {
  await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}

async function waitForCondition(predicate, timeoutMs = 4000, intervalMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return predicate();
}

const COLOR_HELPERS = \`
const parseRgba = (s) => {
  const str = String(s || '');
  const start = str.indexOf('(');
  const end = str.indexOf(')', start + 1);
  if (start < 0 || end < 0) return null;
  const nums = str.slice(start + 1, end).split(',').map((v) => Number(v.trim()));
  if (nums.length < 3) return null;
  return { r: nums[0], g: nums[1], b: nums[2], a: nums.length >= 4 && Number.isFinite(nums[3]) ? nums[3] : 1 };
};
const blend = (top, bottom) => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});
const lum = (c) => {
  const ch = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
};
const ratio = (a, b) => {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const effectiveBg = (el, fallback) => {
  const chain = [];
  let cur = el;
  while (cur && cur.nodeType === 1) {
    chain.push(cur);
    cur = cur.parentElement;
  }
  let bg = fallback;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const c = parseRgba(getComputedStyle(chain[i]).backgroundColor);
    if (c && c.a > 0) bg = blend(c, bg);
  }
  return bg;
};
\`;

app.whenReady().then(async () => {
  let win = null;
  let step = 'init';
  const consoleErrors = [];
  try {
    win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    win.webContents.on('console-message', (ev) => {
      if (ev && (ev.level === 'error' || ev.level >= 3)) {
        consoleErrors.push(String(ev.message || ''));
      }
    });
    win.webContents.debugger.attach('1.3');
    const failedLoads = [];
    win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) failedLoads.push({ errorCode, errorDescription, validatedURL });
    });

    // 1. Cross-origin iframe clickjacking check
    step = 'clickjacking-frame';
    await win.loadURL(ATTACKER_BASE + '/frame-test');
    await waitForCondition(() => failedLoads.some((f) => f.validatedURL === LANDING_URL), 5000, 15);
    const frameCheck = await win.webContents.executeJavaScript(\`
      (() => {
        const ifr = document.getElementById('target');
        let accessible = false;
        let text = '';
        try {
          if (ifr && ifr.contentDocument) {
            accessible = true;
            text = ifr.contentDocument.body ? ifr.contentDocument.body.innerText : '';
          }
        } catch (err) {
          if (!err || err.name !== 'SecurityError') throw err;
          accessible = false;
        }
        return { accessible, hasLandingTitle: /Remote Web Addon Host/i.test(text) };
      })()
    \`);
    const childFrames = win.webContents.mainFrame.framesInSubtree.slice(1);
    const childUrls = childFrames.map((f) => f.url);
    const childHasTitle = [];
    for (const f of childFrames) {
      try {
        const t = await f.executeJavaScript('document.body ? document.body.innerText : ""');
        childHasTitle.push(/Remote Web Addon Host/i.test(String(t || '')));
      } catch (err) {
        childHasTitle.push(false);
      }
    }

    // 2. Load light #ffffff and dark #0d1117 pages, inject content script in Isolated World 998
    async function measureTheme(pathName) {
      step = 'measureTheme:' + pathName;
      await win.loadURL(ATTACKER_BASE + pathName);
      await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: CONTENT_SCRIPT }]).catch((csErr) => {
        throw new Error('CONTENT_SCRIPT_FAILED: ' + (csErr && csErr.message ? csErr.message : String(csErr)));
      });
      await waitForCondition(async () => {
        return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
          code: \`(() => {
            const host = document.getElementById('remote-addon-host-drawer-root');
            const sr = host && host.shadowRoot;
            const badge = sr && sr.querySelector('.rah-badge.err');
            return Boolean(badge && !badge.hasAttribute('hidden'));
          })()\`,
        }]);
      }, 8000, 15);
      return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          \${COLOR_HELPERS}
          const host = document.getElementById('remote-addon-host-drawer-root');
          const sr = host && host.shadowRoot;
          if (!sr) return { ok: false, reason: 'NO_SHADOW' };
          const pageBg = parseRgba(getComputedStyle(document.body).backgroundColor);
          const pill = sr.querySelector('.rah-pill');
          const badge = sr.querySelector('.rah-badge.err');
          const drawer = sr.querySelector('#rah-drawer-panel');
          const pillBg = blend(parseRgba(getComputedStyle(pill).backgroundColor), pageBg);
          const badgeBg = blend(parseRgba(getComputedStyle(badge).backgroundColor), pillBg);
          const badgeFg = parseRgba(getComputedStyle(badge).color);
          const drawerStyle = getComputedStyle(drawer);
          const hostStyle = getComputedStyle(host);
          const initiallyClosed = drawer.hasAttribute('hidden');
          const netInputs = Array.from(sr.querySelectorAll('.rah-net-input')).map((el) => ({
            type: el.getAttribute('type'),
            spellcheck: el.getAttribute('spellcheck'),
          }));
          return {
            ok: true,
            initiallyClosed,
            hostColorScheme: hostStyle.colorScheme,
            badgeText: badge.textContent,
            badgeHidden: badge.hasAttribute('hidden'),
            contrast: Number(ratio(badgeFg, badgeBg).toFixed(2)),
            wordBreak: drawerStyle.wordBreak,
            overflowWrap: drawerStyle.overflowWrap,
            netInputs,
          };
        })()\`,
      }]);
    }

    const light = await measureTheme('/light');
    const dark = await measureTheme('/dark');

    // 3. Open drawer via trusted CDP click on pill (NO forced hidden/data-open mutation!)
    step = 'open-drawer';
    win.showInactive();
    win.webContents.focus();
    const pillPt = await waitForCondition(async () => {
      return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          const host = document.getElementById('remote-addon-host-drawer-root');
          const sr = host && host.shadowRoot;
          const pill = sr && sr.querySelector('.rah-pill');
          if (!pill) return null;
          const r = pill.getBoundingClientRect();
          if (!(r.width > 0 && r.height > 0)) return null;
          const x = Math.round(r.left + r.width / 2);
          const y = Math.round(r.top + r.height / 2);
          const hit = document.elementFromPoint(x, y);
          if (!hit || hit !== host) return null;
          return { x, y };
        })()\`,
      }]);
    }, 8000, 15);
    if (!pillPt) throw new Error('PILL_NOT_HIT_TESTABLE');
    await win.webContents.executeJavaScript(
      'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
    );
    const pillPtStable = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const pill = sr.querySelector('.rah-pill');
        const r = pill.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()\`,
    }]);
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: 'mouseMove', x: pillPtStable.x, y: pillPtStable.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: pillPtStable.x, y: pillPtStable.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: pillPtStable.x, y: pillPtStable.y, button: 'left', clickCount: 1 });
    const drawerOpened = await waitForCondition(async () => {
      return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          const sr = document.getElementById('remote-addon-host-drawer-root')?.shadowRoot;
          const drawer = sr && sr.querySelector('#rah-drawer-panel');
          return Boolean(drawer && !drawer.hasAttribute('hidden'));
        })()\`,
      }]);
    }, 8000, 15);
    if (!drawerOpened) {
      throw new Error('OPEN_DRAWER_FAILED:' + JSON.stringify(pillPtStable));
    }

    // Measure Addons tab .rah-action-btn wrapping and any .rah-net-input present on Addons tab
    step = 'measure-addons-tab';
    const addonsMeasure = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        \${COLOR_HELPERS}
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const pageBg = parseRgba(getComputedStyle(document.body).backgroundColor);
        const btn = sr.querySelector('.rah-action-btn');
        let actionBtn = null;
        if (btn) {
          const br = btn.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(btn);
          const tr = range.getBoundingClientRect();
          actionBtn = {
            text: btn.textContent,
            btnLeft: br.left,
            btnRight: br.right,
            textLeft: tr.left,
            textRight: tr.right,
            scrollWidth: btn.scrollWidth,
            clientWidth: btn.clientWidth,
          };
        }
        const netInputs = Array.from(sr.querySelectorAll('.rah-net-input')).map((el) => {
          const st = getComputedStyle(el);
          const pBg = effectiveBg(el.parentElement, pageBg);
          const borderCol = blend(parseRgba(st.borderTopColor), pBg);
          return {
            tag: el.getAttribute('data-rah-net-input') || el.getAttribute('type'),
            spellcheck: el.getAttribute('spellcheck'),
            borderContrast: Number(ratio(borderCol, pBg).toFixed(2)),
          };
        });
        return { actionBtn, netInputs };
      })()\`,
    }]);

    // Click open the Bridge tab via real CDP click so ALL Bridge .rah-net-input elements & <summary> are visible
    step = 'open-bridge-tab';
    const bridgeTabPt = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const tab = sr.querySelector('[data-rah-tab="bridge"]');
        if (!tab) return null;
        const r = tab.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()\`,
    }]);
    if (!bridgeTabPt) throw new Error('BRIDGE_TAB_NOT_FOUND');
    await sendCdpClick(win.webContents, bridgeTabPt);
    await waitForCondition(async () => {
      return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          const sr = document.getElementById('remote-addon-host-drawer-root')?.shadowRoot;
          const summary = sr && sr.querySelector('summary.rah-net-title');
          return Boolean(summary && summary.getBoundingClientRect().height > 0);
        })()\`,
      }]);
    }, 5000, 15);

    step = 'open-manual-details';
    const summaryPt = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const summary = sr.querySelector('summary.rah-net-title');
        const details = summary && summary.parentElement;
        const r = summary.getBoundingClientRect();
        return { open: Boolean(details && details.open), height: r.height, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()\`,
    }]);
    if (!summaryPt.open) {
      await sendCdpClick(win.webContents, summaryPt);
      await waitForCondition(async () => {
        return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
          code: \`(() => {
            const sr = document.getElementById('remote-addon-host-drawer-root')?.shadowRoot;
            const summary = sr && sr.querySelector('summary.rah-net-title');
            return Boolean(summary && summary.parentElement && summary.parentElement.open);
          })()\`,
        }]);
      }, 3000, 15);
    }

    step = 'measure-bridge-inputs';
    const bridgeMeasure = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        \${COLOR_HELPERS}
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const pageBg = parseRgba(getComputedStyle(document.body).backgroundColor);
        const summary = sr.querySelector('summary.rah-net-title');
        const netInputs = Array.from(sr.querySelectorAll('.rah-net-input')).map((el) => {
          const st = getComputedStyle(el);
          const pBg = effectiveBg(el.parentElement, pageBg);
          const borderCol = blend(parseRgba(st.borderTopColor), pBg);
          return {
            tag: el.getAttribute('data-rah-bridge-pairing-input') ? 'pairing' : (el.getAttribute('data-rah-bridge-url-input') ? 'url' : (el.getAttribute('data-rah-bridge-token-input') ? 'token' : el.getAttribute('type'))),
            spellcheck: el.getAttribute('spellcheck'),
            borderContrast: Number(ratio(borderCol, pBg).toFixed(2)),
          };
        });
        return {
          summaryHeight: summary ? Number(summary.getBoundingClientRect().height.toFixed(2)) : 0,
          netInputs,
        };
      })()\`,
    }]);

    step = 'focus-trap';
    const prepFocusLast = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const drawer = sr.querySelector('#rah-drawer-panel');
        const isOpen = !drawer.hasAttribute('hidden');
        const all = Array.from(drawer.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), summary, a[href], [tabindex]:not([tabindex="-1"])'));
        const visible = all.filter((el) => !el.closest('[hidden]') && el.getClientRects().length > 0);
        if (visible.length === 0) {
          throw new Error('NO_VISIBLE_FOCUSABLES:' + JSON.stringify({
            isOpen,
            drawerHidden: drawer.hasAttribute('hidden'),
            allCount: all.length,
            shellOpen: sr.querySelector('.rah-shell')?.getAttribute('data-open'),
          }));
        }
        const first = visible[0];
        const last = visible[visible.length - 1];
        last.focus();
        return {
          isOpen,
          allCount: all.length,
          visibleCount: visible.length,
          firstDesc: (first.getAttribute('data-rah-lang') || first.getAttribute('data-rah-close') || first.className),
          lastDesc: (last.getAttribute('data-rah-tab') || last.getAttribute('data-rah-close') || last.getAttribute('data-rah-lang') || last.getAttribute('data-rah-bridge-manual-connect') || last.className),
          lastFocused: sr.activeElement === last,
        };
      })()\`,
    }]);
    await sendCdpTab(win.webContents, false);
    await waitForCondition(async () => {
      return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
          const active = sr.activeElement;
          const desc = active ? (active.getAttribute('data-rah-lang') || active.getAttribute('data-rah-close') || active.className) : null;
          return desc === \${JSON.stringify(prepFocusLast.firstDesc)};
        })()\`,
      }]);
    }, 3000, 15);
    const afterTabForward = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const drawer = sr.querySelector('#rah-drawer-panel');
        const active = sr.activeElement;
        return {
          insideDrawer: !!(active && drawer.contains(active)),
          activeClass: active ? active.className : null,
          activeDesc: active ? (active.getAttribute('data-rah-lang') || active.getAttribute('data-rah-close') || active.className) : null,
          isPill: !!(active && active.classList && active.classList.contains('rah-pill')),
        };
      })()\`,
    }]);
    await sendCdpTab(win.webContents, true);
    await waitForCondition(async () => {
      return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
          const active = sr.activeElement;
          const desc = active ? (active.getAttribute('data-rah-tab') || active.getAttribute('data-rah-close') || active.getAttribute('data-rah-lang') || active.getAttribute('data-rah-bridge-manual-connect') || active.className) : null;
          return desc === \${JSON.stringify(prepFocusLast.lastDesc)};
        })()\`,
      }]);
    }, 3000, 15);
    const afterTabBack = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const drawer = sr.querySelector('#rah-drawer-panel');
        const active = sr.activeElement;
        return {
          insideDrawer: !!(active && drawer.contains(active)),
          activeDesc: active ? (active.getAttribute('data-rah-tab') || active.getAttribute('data-rah-close') || active.getAttribute('data-rah-lang') || active.getAttribute('data-rah-bridge-manual-connect') || active.className) : null,
          isPill: !!(active && active.classList && active.classList.contains('rah-pill')),
        };
      })()\`,
    }]);

    process.stdout.write(JSON.stringify({
      frameCheck,
      childUrls,
      childHasTitle,
      failedLoads,
      light,
      dark,
      addonsMeasure,
      bridgeMeasure,
      prepFocusLast,
      afterTabForward,
      afterTabBack,
      consoleErrors,
    }) + '\\n');

    win.destroy();
    app.exit(0);
  } catch (err) {
    process.stderr.write('[step=' + step + '] ' + (err && err.stack ? err.stack : String(err)) + (consoleErrors.length ? ' | consoleErrors=' + JSON.stringify(consoleErrors) : '') + '\\n');
    if (win && !win.isDestroyed()) win.destroy();
    app.exit(1);
  }
});
`,
        'utf8'
      );

      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const args = [...CI_ELECTRON_FLAGS, runnerPath];
      const rawOut = await execFileAsync(ELECTRON_BIN, args, {
        env,
        encoding: 'utf8',
        timeout: 45000,
      });
      const out = JSON.parse(rawOut.trim().split(/\r?\n/).pop());

      // Clickjacking blocked in real Chromium
      assert.equal(out.frameCheck.hasLandingTitle, false);
      assert.equal(
        out.childHasTitle.some(Boolean),
        false,
        `Cross-origin iframe must NOT render landing HTML (childUrls=${JSON.stringify(out.childUrls)})`
      );
      assert.ok(
        out.failedLoads.some((f) => f.validatedURL === lanSrv.installUrl),
        `Expected frame load block for ${lanSrv.installUrl}, got ${JSON.stringify(out.failedLoads)}`
      );
      assert.ok(
        out.failedLoads.some((f) => /BLOCKED_BY_RESPONSE/i.test(String(f.errorDescription || ''))),
        `Expected ERR_BLOCKED_BY_RESPONSE, got ${JSON.stringify(out.failedLoads)}`
      );

      // Drawer starts closed naturally (no forced DOM mutation)
      assert.equal(out.dark.initiallyClosed, true);
      assert.equal(out.light.initiallyClosed, true);

      // Badge contrast >= 4.5 on both light #ffffff and dark #0d1117 + :host color-scheme: dark
      assert.equal(out.light.ok, true);
      assert.equal(out.light.badgeHidden, false, 'Error badge must be visible');
      assert.ok(out.light.contrast >= 4.5, `Light contrast too low: ${out.light.contrast}`);
      assert.equal(out.dark.ok, true);
      assert.ok(out.dark.contrast >= 4.5, `Dark contrast too low: ${out.dark.contrast}`);
      assert.equal(out.light.hostColorScheme, 'dark');
      assert.equal(out.dark.hostColorScheme, 'dark');

      // CSS Korean wrapping + long Korean+URL action button stays within bounds
      assert.equal(out.light.wordBreak, 'keep-all');
      assert.equal(out.light.overflowWrap, 'break-word');
      assert.ok(out.addonsMeasure.actionBtn, 'Expected .rah-action-btn rendered on Addons tab');
      assert.ok(
        out.addonsMeasure.actionBtn.scrollWidth <= out.addonsMeasure.actionBtn.clientWidth + 1,
        `Action button overflowed: ${JSON.stringify(out.addonsMeasure.actionBtn)}`
      );
      assert.ok(
        out.addonsMeasure.actionBtn.textLeft >= out.addonsMeasure.actionBtn.btnLeft - 1 &&
          out.addonsMeasure.actionBtn.textRight <= out.addonsMeasure.actionBtn.btnRight + 1,
        `Action button text escaped bounds: ${JSON.stringify(out.addonsMeasure.actionBtn)}`
      );

      // ALL .rah-net-input elements (Addons + Bridge tab) satisfy spellcheck="false" and border contrast >= 3:1
      const allNetInputs = [...out.addonsMeasure.netInputs, ...out.bridgeMeasure.netInputs];
      assert.ok(out.bridgeMeasure.netInputs.length >= 3, `Expected all 3 Bridge .rah-net-input elements, got ${JSON.stringify(out.bridgeMeasure.netInputs)}`);
      for (const inp of allNetInputs) {
        assert.equal(inp.spellcheck, 'false', `Expected spellcheck="false" on ${JSON.stringify(inp)}`);
        assert.ok(inp.borderContrast >= 3, `Expected border contrast >= 3:1 on ${JSON.stringify(inp)}`);
      }

      // Bridge <summary class="rah-net-title"> height >= 24px
      assert.ok(out.bridgeMeasure.summaryHeight >= 24, `Summary height too small: ${out.bridgeMeasure.summaryHeight}`);

      // Focus trap holds trusted Tab & Shift+Tab inside modal
      assert.equal(out.prepFocusLast.isOpen, true);
      assert.ok(out.prepFocusLast.allCount > out.prepFocusLast.visibleCount, 'Hidden inactive tab buttons must be present');
      assert.equal(out.prepFocusLast.lastFocused, true);
      assert.equal(out.afterTabForward.insideDrawer, true, `Tab escaped drawer: ${JSON.stringify(out.afterTabForward)}`);
      assert.equal(out.afterTabForward.isPill, false);
      assert.equal(out.afterTabForward.activeDesc, out.prepFocusLast.firstDesc);
      assert.equal(out.afterTabBack.insideDrawer, true);
      assert.equal(out.afterTabBack.isPill, false);
      assert.equal(out.afterTabBack.activeDesc, out.prepFocusLast.lastDesc);
    } finally {
      if (lanSrv) await lanSrv.close('test_done');
      if (attackerSrv) await new Promise((r) => attackerSrv.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  })
);

test(
  'v6.0.5 (Real Chromium): about:blank iframe cross-realm promise-safe blocks all 10 poisoned built-in prototypes with zero dynamic eval',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-E2E-0009', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-E2E-0011'], async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
    try {
      const promiseSafeSrc = fs.readFileSync(
        path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js'),
        'utf8'
      );
      const runnerPath = path.join(tmpDir, 'iframe-cross-realm-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const { app, BrowserWindow } = require('electron');
const PROMISE_SAFE_SRC = ${JSON.stringify(promiseSafeSrc)};

app.whenReady().then(async () => {
  let win = null;
  let step = 'init';
  const consoleErrors = [];
  try {
    win = new BrowserWindow({
      width: 640,
      height: 480,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    win.webContents.on('console-message', (ev) => {
      if (ev && (ev.level === 'error' || ev.level >= 3)) {
        consoleErrors.push(String(ev.message || ''));
      }
    });
    step = 'load-about-blank';
    await win.loadURL('about:blank');
    step = 'execute-cross-realm-probe';
    const execCode =
      '(async () => {\\n' +
      '  const ps = (function() {\\n' +
      '    const module = { exports: {} };\\n' +
      '    const exports = module.exports;\\n' +
      '    const require = () => ({});\\n' +
      PROMISE_SAFE_SRC +
      '\\n    return module.exports;\\n' +
      '  })();\\n' +
      \`
        const makeBlankIframe = () => new Promise((resolve) => {
          const ifr = document.createElement('iframe');
          ifr.src = 'about:blank';
          ifr.addEventListener('load', () => resolve(ifr), { once: true });
          document.body.appendChild(ifr);
        });

        const hijacks = [];
        const record = (label) => hijacks.push(label);

        // 1. Poisoned iframe with all 10 built-in prototypes carrying .prototype.then
        const poisonIfr = await makeBlankIframe();
        const pw = poisonIfr.contentWindow;
        const pd = poisonIfr.contentDocument;
        const fnScript = pd.createElement('script');
        fnScript.textContent = 'window.__crossFn = function crossFnSample() { return 7; }; window.__crossFnFrozen = Object.freeze(function frozenCrossFn() { return 9; });';
        pd.head.appendChild(fnScript);

        pw.Array.prototype.then = function(r) { record('CROSS_ARRAY'); r('HIJACKED_ARRAY'); };
        pw.Function.prototype.then = function(r) { record('CROSS_FUNCTION'); r('HIJACKED_FUNCTION'); };
        pw.Object.prototype.then = function(r) { record('CROSS_OBJECT'); r('HIJACKED_OBJECT'); };
        pw.Date.prototype.then = function(r) { record('CROSS_DATE'); r('HIJACKED_DATE'); };
        delete pw.Date.prototype.constructor;
        pw.Map.prototype.then = function(r) { record('CROSS_MAP'); r('HIJACKED_MAP'); };
        delete pw.Map.prototype.constructor;
        pw.Set.prototype.then = function(r) { record('CROSS_SET'); r('HIJACKED_SET'); };
        pw.RegExp.prototype.then = function(r) { record('CROSS_REGEXP'); r('HIJACKED_REGEXP'); };
        pw.Error.prototype.then = function(r) { record('CROSS_ERROR'); r('HIJACKED_ERROR'); };
        pw.Promise.prototype.then = function(r) { record('CROSS_PROMISE'); r('HIJACKED_PROMISE'); };
        pw.Uint8Array.prototype.then = function(r) { record('CROSS_UINT8ARRAY'); r('HIJACKED_UINT8ARRAY'); };
        Object.getPrototypeOf(pw.Uint8Array.prototype).then = function(r) { record('CROSS_TYPEDARRAY'); r('HIJACKED_TYPEDARRAY'); };

        const crossArr = new pw.Array(1, 2, 3);
        const crossArrFrozen = pw.Object.freeze(new pw.Array(4, 5));
        const crossFn = pw.__crossFn;
        const crossFnFrozen = pw.__crossFnFrozen;
        const crossObjFrozen = pw.Object.freeze(Object.assign(new pw.Object(), { safe: 123 }));
        const crossDate = pw.Object.freeze(new pw.Date(1700000000000));
        const crossMap = pw.Object.freeze(new pw.Map([['k', 'v']]));
        const crossSet = pw.Object.freeze(new pw.Set([42]));
        const crossRegExp = pw.Object.freeze(new pw.RegExp('abc'));
        const crossError = pw.Object.freeze(new pw.Error('cross-err'));
        const crossPromiseProtoObj = pw.Object.freeze(pw.Object.create(pw.Promise.prototype));
        const crossUint8 = new pw.Uint8Array([1, 2]);

        const resArr = await ps.makeResolvedPromise(crossArr);
        const resArrFrozen = await ps.makeResolvedPromise(crossArrFrozen);
        const resFn = await ps.makeResolvedPromise(crossFn);
        const resFnFrozen = await ps.makeResolvedPromise(crossFnFrozen);
        const resObj = await ps.makeResolvedPromise(crossObjFrozen);
        const resDate = await ps.safeResolveAndThen(crossDate, (v) => v);
        const resMap = await ps.safeResolveAndThen(crossMap, (v) => v);
        const resSet = await ps.safeResolveAndThen(crossSet, (v) => v);
        const resRegExp = await ps.safeResolveAndThen(crossRegExp, (v) => v);
        const resError = await ps.safeResolveAndThen(crossError, (v) => v);
        const resPromiseProto = await ps.safeResolveAndThen(crossPromiseProtoObj, (v) => v);
        const resUint8 = await ps.safeResolveAndThen(crossUint8, (v) => v);
        const obsArrAsync = ps.observeAsyncValue(crossArr).isAsync;
        const obsFnAsync = ps.observeAsyncValue(crossFn).isAsync;
        const obsObjAsync = ps.observeAsyncValue(crossObjFrozen).isAsync;
        const obsPromiseProtoAsync = ps.observeAsyncValue(crossPromiseProtoObj).isAsync;

        // 1b. Cross-realm frozen native Promise with poisoned Symbol.species
        const speciesIfr = await makeBlankIframe();
        const spw = speciesIfr.contentWindow;
        Object.defineProperty(spw.Promise, Symbol.species, {
          configurable: true,
          get() { return function Hijack() {}; },
        });
        spw.Object.freeze(spw.Promise.prototype);
        const crossFrozenPoisonSpecies = spw.Object.freeze(spw.Promise.resolve(1));
        const crossFrozenPoisonIsNative = ps.isNativePromise(crossFrozenPoisonSpecies);

        // 2. Stripped Object.prototype iframe
        const strippedIfr = await makeBlankIframe();
        const sw = strippedIfr.contentWindow;
        sw.Object.prototype.then = function(r) { record('CROSS_STRIPPED_OBJ'); r('HIJACKED_STRIPPED_OBJ'); };
        for (const k of ['constructor','hasOwnProperty','isPrototypeOf','propertyIsEnumerable','toString','valueOf','toLocaleString','__defineGetter__','__defineSetter__','__lookupGetter__','__lookupSetter__']) {
          delete sw.Object.prototype[k];
        }
        const strippedObj = sw.Object.freeze(Object.assign(new sw.Object(), { intact: true }));
        const resStripped = await ps.makeResolvedPromise(strippedObj);

        // 3. Clean iframe native Promise & own-property custom thenable
        const cleanIfr = await makeBlankIframe();
        const cw = cleanIfr.contentWindow;
        const crossNativePromise = cw.Promise.resolve('CROSS_PROMISE_OK');
        const resCleanPromise = await ps.makeResolvedPromise(crossNativePromise);
        const resOwnThenable = await ps.makeResolvedPromise({ then(r) { r('LEGIT_OWN'); } });

        poisonIfr.remove();
        speciesIfr.remove();
        strippedIfr.remove();
        cleanIfr.remove();

        return {
          hijacks,
          arrJoined: Array.from(resArr).join(','),
          arrFrozenJoined: Array.from(resArrFrozen).join(','),
          fnVal: resFn(),
          fnFrozenVal: resFnFrozen(),
          objSafe: resObj.safe,
          dateMs: resDate.getTime(),
          mapK: resMap.get('k'),
          setHas42: resSet.has(42),
          regexpSource: resRegExp.source,
          errorMsg: resError.message,
          promiseProtoIsObj: typeof resPromiseProto === 'object' && resPromiseProto !== null,
          uint8Joined: Array.from(resUint8).join(','),
          obsArrAsync,
          obsFnAsync,
          obsObjAsync,
          obsPromiseProtoAsync,
          crossFrozenPoisonIsNative,
          strippedIntact: resStripped.intact,
          resCleanPromise,
          resOwnThenable,
        };
      })()
      \`;
    const result = await win.webContents.executeJavaScript(execCode);
    step = 'write-result';
    process.stdout.write(JSON.stringify(result) + '\\n');
    win.destroy();
    app.exit(0);
  } catch (err) {
    process.stderr.write('[step=' + step + '] ' + (err && err.stack ? err.stack : String(err)) + (consoleErrors.length ? ' | consoleErrors=' + JSON.stringify(consoleErrors) : '') + '\\n');
    if (win && !win.isDestroyed()) win.destroy();
    app.exit(1);
  }
});
`,
        'utf8'
      );
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const args = [...CI_ELECTRON_FLAGS, runnerPath];
      const rawOut = await execFileAsync(ELECTRON_BIN, args, {
        env,
        encoding: 'utf8',
        timeout: 45000,
      });
      const out = JSON.parse(rawOut.trim().split(/\r?\n/).pop());
      assert.deepEqual(out.hijacks, [], `Cross-realm iframe hijacks detected: ${out.hijacks.join(', ')}`);
      assert.equal(out.arrJoined, '1,2,3');
      assert.equal(out.arrFrozenJoined, '4,5');
      assert.equal(out.fnVal, 7);
      assert.equal(out.fnFrozenVal, 9);
      assert.equal(out.objSafe, 123);
      assert.equal(out.dateMs, 1700000000000);
      assert.equal(out.mapK, 'v');
      assert.equal(out.setHas42, true);
      assert.equal(out.regexpSource, 'abc');
      assert.equal(out.errorMsg, 'cross-err');
      assert.equal(out.promiseProtoIsObj, true);
      assert.equal(out.uint8Joined, '1,2');
      assert.equal(out.obsArrAsync, false);
      assert.equal(out.obsFnAsync, false);
      assert.equal(out.obsObjAsync, false);
      assert.equal(out.obsPromiseProtoAsync, false);
      assert.equal(out.crossFrozenPoisonIsNative, false);
      assert.equal(out.strippedIntact, true);
      assert.equal(out.resCleanPromise, 'CROSS_PROMISE_OK');
      assert.equal(out.resOwnThenable, 'LEGIT_OWN');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  })
);

test(
  'v6.0.5 (Real Chromium): host-settings-ui, ui-schema-renderer, and toast-manager isolation, contrast, targets, IME, port error clear, and list focus',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-E2E-0012', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-ui-e2e-'));
    try {
      const bundleSrc = buildRendererModuleBundleSource([
        'src/runtime/renderer/host-settings-ui.js',
        'src/runtime/renderer/ui-schema-renderer.js',
        'src/runtime/renderer/toast-manager.js',
        'src/runtime/renderer/theme-i18n.js',
      ]);
      const bundlePath = path.join(tmpDir, 'renderer-ui-bundle.js');
      fs.writeFileSync(bundlePath, bundleSrc, 'utf8');
      const runnerPath = path.join(tmpDir, 'ui-a11y-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');

const BUNDLE_LOADER = fs.readFileSync(${JSON.stringify(bundlePath)}, 'utf8');

app.whenReady().then(async () => {
  let win = null;
  let step = 'init';
  const consoleErrors = [];
  try {
    win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    win.webContents.on('console-message', (ev) => {
      if (ev && (ev.level === 'error' || ev.level >= 3)) {
        consoleErrors.push(String(ev.message || ''));
      }
    });
    step = 'load-blank';
    await win.loadURL('about:blank');
    step = 'run-ui-checks';
    const scriptPrefix = '(async () => { const load = ' + BUNDLE_LOADER + ';\\n';
    const scriptBody = \`
        const parseRgba = (s) => {
          const str = String(s || '');
          const start = str.indexOf('(');
          const end = str.indexOf(')', start + 1);
          if (start < 0 || end < 0) return null;
          const nums = str.slice(start + 1, end).split(',').map((v) => Number(v.trim()));
          if (nums.length < 3) return null;
          return { r: nums[0], g: nums[1], b: nums[2], a: nums.length >= 4 && Number.isFinite(nums[3]) ? nums[3] : 1 };
        };
        const blend = (top, bottom) => ({
          r: top.r * top.a + bottom.r * (1 - top.a),
          g: top.g * top.a + bottom.g * (1 - top.a),
          b: top.b * top.a + bottom.b * (1 - top.a),
          a: 1,
        });
        const lum = (c) => {
          const ch = (v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
        };
        const ratio = (a, b) => {
          const la = lum(a);
          const lb = lum(b);
          return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        };
        const effectiveBg = (el, fallback) => {
          const chain = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            chain.push(cur);
            cur = cur.parentElement;
          }
          let bg = fallback;
          for (let i = chain.length - 1; i >= 0; i -= 1) {
            const c = parseRgba(getComputedStyle(chain[i]).backgroundColor);
            if (c && c.a > 0) bg = blend(c, bg);
          }
          return bg;
        };

        // Spy on attachShadow to verify CLOSED mode while still returning real shadowRoot for measurement
        const shadowCalls = [];
        const createdShadows = new WeakMap();
        const origAttachShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function(init) {
          shadowCalls.push({ tag: this.tagName, mode: init && init.mode, attr: this.getAttribute('data-addon-host-admin-pane') || this.getAttribute('data-addon-host-plugin-settings-pane') || this.getAttribute('data-ag-toast-host') || this.getAttribute('role') || '' });
          const sr = origAttachShadow.call(this, init);
          createdShadows.set(this, sr);
          return sr;
        };

        const { createHostSettingsUi } = load('src/runtime/renderer/host-settings-ui.js');
        const { createSchemaUiController, SCHEMA_UI_CSS } = load('src/runtime/renderer/ui-schema-renderer.js');
        const { createToastAndDialogManager } = load('src/runtime/renderer/toast-manager.js');
        const { createThemeAndI18n } = load('src/runtime/renderer/theme-i18n.js');

        // 1. host-settings-ui: light theme, inline schema/canvas isolation, IME composition on refresh, port error clear
        document.body.style.backgroundColor = '#ffffff';
        document.body.style.color = '#0f172a';
        const shell = document.createElement('div');
        shell.style.display = 'flex';
        shell.style.width = '1120px';
        shell.style.height = '650px';
        const navParent = document.createElement('div');
        navParent.style.width = '200px';
        navParent.style.backgroundColor = '#ffffff';
        const refNav = document.createElement('button');
        refNav.textContent = 'General';
        refNav.style.backgroundColor = 'transparent';
        refNav.style.color = '#0f172a';
        navParent.appendChild(refNav);
        const refNav2 = document.createElement('button');
        refNav2.textContent = 'Appearance';
        refNav2.style.backgroundColor = 'transparent';
        refNav2.style.color = '#0f172a';
        navParent.appendChild(refNav2);
        const contentPane = document.createElement('div');
        contentPane.style.width = '900px';
        contentPane.style.height = '600px';
        contentPane.style.backgroundColor = '#ffffff';
        shell.appendChild(navParent);
        shell.appendChild(contentPane);
        document.body.appendChild(shell);

        const themeI18n = createThemeAndI18n(document, window, { defaultMode: 'light', defaultLocale: 'ko' });
        let refreshResolve = null;
        let refreshCount = 0;
        const baseAdminState = () => ({
          ok: true,
          host: { version: '6.0.5', buildSha8: '12345678', profileId: 'antigravity-desktop' },
          addons: [],
          remoteBundle: { built: false, stale: false },
          remoteBridge: { configured: true, enabled: false, port: 19384, bindHost: '127.0.0.1', running: false },
          updates: { host: null, plugins: [] },
        });
        let inlineHost = null;
        const fakeSpc = {
          setInlineHost(h) { inlineHost = h; return () => { inlineHost = null; }; },
          onChange() { return () => {}; },
          listPages() { return []; },
        };
        const ui = createHostSettingsUi(document, window, {
          themeAndI18n: themeI18n,
          settingsPageCoordinator: fakeSpc,
          settingsUi: { anchorGroups: [['General'], ['Appearance']] },
          hostBridge: {
            getHostAdminState() {
              refreshCount += 1;
              if (refreshCount >= 2) {
                return new Promise((r) => { refreshResolve = () => r(baseAdminState()); });
              }
              return Promise.resolve(baseAdminState());
            },
            configureRemoteBridge: async () => ({ ok: true }),
            installAddonFromGitHub: async () => ({ ok: true }),
          },
        });
        ui.start();
        ui.openPanel();
        await new Promise((r) => setTimeout(r, 80));

        // Light-theme active nav contrast >= 4.5:1
        const activeNav = navParent.querySelector('[data-addon-host-admin-nav]');
        if (!activeNav) throw new Error('ACTIVE_NAV_MISSING');
        const activeNavStyle = getComputedStyle(activeNav);
        const activeNavBg = effectiveBg(activeNav, parseRgba('rgb(255, 255, 255)'));
        const activeNavFg = parseRgba(activeNavStyle.color);
        const activeNavContrast = Number(ratio(activeNavFg, activeNavBg).toFixed(2));

        // Admin pane shadowRoot + IME composition on [data-ah-github-url="1"] during refresh()
        const adminHost = contentPane.querySelector('[data-addon-host-admin-pane="true"]');
        if (!adminHost) throw new Error('ADMIN_HOST_MISSING');
        const adminSr = createdShadows.get(adminHost);
        const ghInput = adminSr.querySelector('[data-ah-github-url="1"]');
        if (!ghInput) throw new Error('GH_INPUT_MISSING:' + adminSr.textContent.slice(0, 200));
        ghInput.focus();
        ghInput.value = 'https://github.com/test/가';
        ghInput.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '가' }));
        const refProm = ui.refresh();
        await new Promise((r) => setTimeout(r, 20));
        if (refreshResolve) refreshResolve();
        await refProm;
        await new Promise((r) => setTimeout(r, 20));
        const imePreserved = {
          sameNode: adminSr.querySelector('[data-ah-github-url="1"]') === ghInput,
          connected: ghInput.isConnected,
          focused: adminSr.activeElement === ghInput,
          value: ghInput.value,
        };
        ghInput.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '가' }));

        // Invalid port shows #ah-bridge-port-error, valid port removes it (use CDP trusted input/click)
        globalThis.__testAdminSr = adminSr;
        globalThis.__testUi = ui;
        globalThis.__testInlineHost = inlineHost;
        globalThis.__testCreatedShadows = createdShadows;
        globalThis.__testShadowCalls = shadowCalls;
        globalThis.__testLoad = load;
        return {
          activeNavContrast,
          imePreserved,
          phase: 'ready-for-port-cdp',
        };
      })()
    \`;
    const part1 = await win.webContents.executeJavaScript(scriptPrefix + scriptBody);
    win.webContents.debugger.attach('1.3');
    win.showInactive();
    win.webContents.focus();
    const clickPort = async (selector) => {
      const pt = await win.webContents.executeJavaScript(
        '(() => { const el = globalThis.__testAdminSr.querySelector(' + JSON.stringify(selector) + '); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()'
      );
      if (!pt) throw new Error('MISSING_EL:' + selector);
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    };
    const clearAndType = async (selector, text) => {
      await clickPort(selector);
      await win.webContents.executeJavaScript(
        '(() => { const el = globalThis.__testAdminSr.querySelector(' + JSON.stringify(selector) + '); el.focus(); el.value = ""; })()'
      );
      await win.webContents.debugger.sendCommand('Input.insertText', { text });
    };
    await clearAndType('[data-ah-bridge-port]', '1938499');
    await clickPort('[data-ah-bridge-save]');
    const portErrBefore = await win.webContents.executeJavaScript('Boolean(globalThis.__testAdminSr.querySelector("#ah-bridge-port-error"))');
    await clearAndType('[data-ah-bridge-port]', '19384');
    const portAfter = await win.webContents.executeJavaScript(
      '({ errAfter: Boolean(globalThis.__testAdminSr.querySelector("#ah-bridge-port-error")), invalidAfter: globalThis.__testAdminSr.querySelector("[data-ah-bridge-port]").getAttribute("aria-invalid") })'
    );
    const part2Prefix = '(async () => { const load = globalThis.__testLoad;\\n';
    const part2Body = \`
        const parseRgba = (s) => {
          const str = String(s || '');
          const start = str.indexOf('(');
          const end = str.indexOf(')', start + 1);
          if (start < 0 || end < 0) return null;
          const nums = str.slice(start + 1, end).split(',').map((v) => Number(v.trim()));
          if (nums.length < 3) return null;
          return { r: nums[0], g: nums[1], b: nums[2], a: nums.length >= 4 && Number.isFinite(nums[3]) ? nums[3] : 1 };
        };
        const blend = (top, bottom) => ({
          r: top.r * top.a + bottom.r * (1 - top.a),
          g: top.g * top.a + bottom.g * (1 - top.a),
          b: top.b * top.a + bottom.b * (1 - top.a),
          a: 1,
        });
        const lum = (c) => {
          const ch = (v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
        };
        const ratio = (a, b) => {
          const la = lum(a);
          const lb = lum(b);
          return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        };
        const effectiveBg = (el, fallback) => {
          const chain = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            chain.push(cur);
            cur = cur.parentElement;
          }
          let bg = fallback;
          for (let i = chain.length - 1; i >= 0; i -= 1) {
            const c = parseRgba(getComputedStyle(chain[i]).backgroundColor);
            if (c && c.a > 0) bg = blend(c, bg);
          }
          return bg;
        };
        const ui = globalThis.__testUi;
        const inlineHost = globalThis.__testInlineHost;
        const createdShadows = globalThis.__testCreatedShadows;
        const shadowCalls = globalThis.__testShadowCalls;
        const { createSchemaUiController, SCHEMA_UI_CSS } = load('src/runtime/renderer/ui-schema-renderer.js');
        const { createToastAndDialogManager } = load('src/runtime/renderer/toast-manager.js');
        const { createThemeAndI18n } = load('src/runtime/renderer/theme-i18n.js');

        // mountInlinePage (schema & canvas) isolation: handle.element === null, CLOSED shadowRoot, restricted canvas rejected, no attribution badge inside bodyEl.getRootNode()
        const hSchema = inlineHost.mountInlinePage({
          pluginMeta: { pluginId: 'p-schema', displayName: 'Schema Plugin', trustLevel: 'restricted' },
          key: 'p-schema:main',
          pageId: 'main',
          title: 'Schema Page',
          kind: 'schema',
          spec: { schema: { type: 'text', text: 'Hello' } },
        });
        const schemaPaneEl = document.querySelector('[data-addon-host-settings-page="p-schema:main"]');
        const schemaHandleShadowNull = hSchema && hSchema.element === null && Boolean(schemaPaneEl) && schemaPaneEl.shadowRoot === null;

        let restrictedCanvasRejected = false;
        try {
          inlineHost.mountInlinePage({
            pluginMeta: { pluginId: 'p-rcanvas', displayName: 'Restricted Canvas', trustLevel: 'restricted' },
            key: 'p-rcanvas:main',
            pageId: 'main',
            title: 'Restricted Canvas',
            kind: 'canvas',
            spec: { render() {} },
          });
        } catch (err) {
          restrictedCanvasRejected = Boolean(err && String(err.message || err).includes('ERR_RESTRICTED_CANVAS_FORBIDDEN'));
        }

        let canvasCheck = null;
        const hCanvas = inlineHost.mountInlinePage({
          pluginMeta: { pluginId: 'p-canvas', displayName: 'Canvas Plugin', trustLevel: 'trusted' },
          key: 'p-canvas:main',
          pageId: 'main',
          title: 'Canvas Page',
          kind: 'canvas',
          spec: {
            render(bodyEl) {
              const rootNode = bodyEl.getRootNode();
              canvasCheck = {
                parentNull: bodyEl.parentElement === null,
                hasAttrBadge: Boolean(rootNode.querySelector && rootNode.querySelector('[data-addon-host-attribution]')),
                hasAttrHost: Boolean(rootNode.querySelector && rootNode.querySelector('[data-addon-host-attribution-host]')),
                restrictedCanvasRejected,
              };
            },
          },
        });
        const canvasPaneEl = document.querySelector('[data-addon-host-settings-page="p-canvas:main"]');
        const canvasHandleShadowNull = hCanvas && hCanvas.element === null && Boolean(canvasPaneEl) && canvasPaneEl.shadowRoot === null;
        ui.dispose();

        // 2. ui-schema-renderer: unchecked toggle track/border contrast >= 3:1, checkbox & range height >= 24px, list update() focus preservation
        const measureSchemaTheme = (mode) => {
          const wrap = document.createElement('div');
          wrap.setAttribute('data-ag-theme', mode);
          const bgHex = mode === 'dark' ? '#161b24' : '#f8fafc';
          wrap.style.backgroundColor = bgHex;
          wrap.style.padding = '16px';
          const ti = createThemeAndI18n(document, window, { defaultMode: mode, defaultLocale: 'ko' });
          const st = document.createElement('style');
          st.textContent = ti.buildTokenCss(mode) + String.fromCharCode(10) + SCHEMA_UI_CSS;
          wrap.appendChild(st);
          const host = document.createElement('div');
          wrap.appendChild(host);
          document.body.appendChild(wrap);
          const ctrl = createSchemaUiController(document, host, {
            tree: {
              type: 'stack',
              children: [
                { type: 'toggle', id: 'tg1', label: 'Toggle', checked: false },
                { type: 'slider', id: 'sl1', label: 'Slider', min: 0, max: 100, value: 50 },
                {
                  type: 'list',
                  id: 'ls1',
                  items: [
                    { id: 'item-1', label: 'First', actions: [{ actionId: 'edit', label: 'Edit' }] },
                  ],
                },
              ],
            },
          });
          const cb = host.querySelector('input[type="checkbox"]');
          const rng = host.querySelector('input[type="range"]');
          const cbSt = getComputedStyle(cb);
          const pBg = effectiveBg(cb.parentElement, parseRgba(bgHex === '#161b24' ? 'rgb(22, 27, 36)' : 'rgb(248, 250, 252)'));
          const trackBg = blend(parseRgba(cbSt.backgroundColor), pBg);
          const trackBorder = blend(parseRgba(cbSt.borderTopColor), pBg);
          const res = {
            trackContrast: Number(ratio(trackBg, pBg).toFixed(2)),
            borderContrast: Number(ratio(trackBorder, pBg).toFixed(2)),
            cbHeight: Number(cb.getBoundingClientRect().height.toFixed(2)),
            rangeHeight: Number(rng.getBoundingClientRect().height.toFixed(2)),
            listFocusPreserved: false,
          };
          const editBtn = host.querySelector('.ag-list-actions button');
          editBtn.focus();
          ctrl.update({
            type: 'stack',
            children: [
              { type: 'toggle', id: 'tg1', label: 'Toggle', checked: false },
              { type: 'slider', id: 'sl1', label: 'Slider', min: 0, max: 100, value: 50 },
              {
                type: 'list',
                id: 'ls1',
                items: [
                  { id: 'item-1', label: 'First', actions: [{ actionId: 'edit', label: 'Edit' }] },
                  { id: 'item-2', label: 'Second', actions: [{ actionId: 'edit', label: 'Edit' }] },
                ],
              },
            ],
          });
          const activeAfter = document.activeElement;
          res.listFocusPreserved = Boolean(
            activeAfter &&
            activeAfter.tagName === 'BUTTON' &&
            activeAfter.getAttribute('data-ag-item-id') === 'item-1'
          );
          if (typeof ctrl.dispose === 'function') ctrl.dispose();
          else if (typeof ctrl.destroy === 'function') ctrl.destroy();
          wrap.remove();
          return res;
        };
        const schemaDark = measureSchemaTheme('dark');
        const schemaLight = measureSchemaTheme('light');

        // 3. toast-manager: toast & dialog shadow roots are CLOSED
        const beforeToastCalls = shadowCalls.length;
        const tm = createToastAndDialogManager(document, window, {});
        tm.showToast({ pluginId: 'tm-p', displayName: 'Toast Plugin' }, { message: 'Hello', variant: 'info', durationMs: 5000 });
        const confirmPromise = tm.confirm({ pluginId: 'tm-p', displayName: 'Toast Plugin' }, { title: 'Confirm', message: 'Are you sure?' });
        const tmCalls = shadowCalls.slice(beforeToastCalls);
        const toastHostEl = document.body.querySelector('[data-addon-host-toast-root="1"]') || Array.from(document.body.children).find((el) => el.shadowRoot === null && createdShadows.has(el) && createdShadows.get(el).querySelector('.ag-toast-list'));
        const dlgEl = document.body.querySelector('dialog');
        const dlgInnerShadowNull = Boolean(dlgEl && dlgEl.firstChild && dlgEl.firstChild.shadowRoot === null);
        const toastShadowNull = Boolean(toastHostEl && toastHostEl.shadowRoot === null);
        const dlgShadowNull = Boolean(dlgEl && dlgEl.shadowRoot === null && dlgInnerShadowNull);
        const allTmClosed = tmCalls.length >= 2 && tmCalls.every((c) => c.mode === 'closed');
        tm.dispose();
        await confirmPromise.catch(() => {});

        return {
          schemaHandleShadowNull,
          canvasHandleShadowNull,
          canvasCheck,
          schemaDark,
          schemaLight,
          tmCalls,
          allTmClosed,
          toastShadowNull,
          dlgShadowNull,
        };
      })()
    \`;
    const part2 = await win.webContents.executeJavaScript(part2Prefix + part2Body);
    const result = {
      activeNavContrast: part1.activeNavContrast,
      imePreserved: part1.imePreserved,
      portErrBefore,
      portErrAfter: part2.errAfter !== undefined ? part2.errAfter : portAfter.errAfter,
      portInvalidAfter: portAfter.invalidAfter,
      ...part2,
    };
    process.stdout.write(JSON.stringify(result) + '\\n');
    win.destroy();
    app.exit(0);
  } catch (err) {
    process.stderr.write('[step=' + step + '] ' + (err && err.stack ? err.stack : String(err)) + (consoleErrors.length ? ' | consoleErrors=' + JSON.stringify(consoleErrors) : '') + '\\n');
    if (win && !win.isDestroyed()) win.destroy();
    app.exit(1);
  }
});
`,
        'utf8'
      );
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const rawOut = await execFileAsync(ELECTRON_BIN, [...CI_ELECTRON_FLAGS, runnerPath], {
        env,
        encoding: 'utf8',
        timeout: 45000,
      });
      const out = JSON.parse(rawOut.trim().split(/\r?\n/).pop());

      // host-settings-ui checks
      assert.equal(out.schemaHandleShadowNull, true);
      assert.equal(out.canvasHandleShadowNull, true);
      assert.ok(out.canvasCheck, 'Expected canvas render callback to execute');
      assert.equal(out.canvasCheck.parentNull, true);
      assert.equal(out.canvasCheck.restrictedCanvasRejected, true);
      assert.equal(out.canvasCheck.hasAttrBadge, false);
      assert.equal(out.canvasCheck.hasAttrHost, false);
      assert.ok(out.activeNavContrast >= 4.5, `Light active nav contrast too low: ${out.activeNavContrast}`);
      assert.equal(out.imePreserved.sameNode, true, 'IME input DOM node must be preserved on refresh()');
      assert.equal(out.imePreserved.connected, true);
      assert.equal(out.imePreserved.focused, true);
      assert.equal(out.imePreserved.value, 'https://github.com/test/가');
      assert.equal(out.portErrBefore, true, 'Invalid port should display #ah-bridge-port-error');
      assert.equal(out.portErrAfter, false, 'Valid port entry must remove #ah-bridge-port-error');
      assert.equal(out.portInvalidAfter, null);

      // ui-schema-renderer checks
      assert.ok(out.schemaDark.trackContrast >= 3, `Dark unchecked toggle track contrast too low: ${out.schemaDark.trackContrast}`);
      assert.ok(out.schemaDark.borderContrast >= 3, `Dark unchecked toggle border contrast too low: ${out.schemaDark.borderContrast}`);
      assert.ok(out.schemaLight.trackContrast >= 3, `Light unchecked toggle track contrast too low: ${out.schemaLight.trackContrast}`);
      assert.ok(out.schemaLight.borderContrast >= 3, `Light unchecked toggle border contrast too low: ${out.schemaLight.borderContrast}`);
      assert.ok(out.schemaDark.cbHeight >= 24, `Checkbox height too small: ${out.schemaDark.cbHeight}`);
      assert.ok(out.schemaDark.rangeHeight >= 24, `Range slider height too small: ${out.schemaDark.rangeHeight}`);
      assert.equal(out.schemaDark.listFocusPreserved, true, 'List update() must preserve focus on action button');
      assert.equal(out.schemaLight.listFocusPreserved, true, 'List update() must preserve focus on action button');

      // toast-manager checks
      assert.equal(out.allTmClosed, true, `Expected all toast/dialog shadow roots CLOSED, got ${JSON.stringify(out.tmCalls)}`);
      assert.equal(out.toastShadowNull, true);
      assert.equal(out.dlgShadowNull, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  })
);
