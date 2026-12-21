'use strict';

/**
 * Real Electron Chromium E2E test for Remote Web security and accessibility invariants:
 *  - Cross-origin iframe embedding of remote-lan-server landing HTML is BLOCKED by frame-ancestors 'none' / X-Frame-Options: DENY.
 *  - Remote Drawer modal focus trap keeps trusted Tab/Shift+Tab inside the dialog when hidden tab panes are present.
 *  - .rah-badge.err computed contrast (alpha-composited over .rah-pill and page bg) is >= 4.5:1 on BOTH light #ffffff and dark #0d1117 pages.
 *  - Drawer CSS applies word-break: keep-all and overflow-wrap: break-word, and .rah-net-input carries spellcheck="false".
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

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

let ELECTRON_BIN = null;
try {
  ELECTRON_BIN = require('electron');
} catch {
  ELECTRON_BIN = null;
}

test(
  'v6.0.5 (Real Chromium): clickjacking blocked, modal focus trap holds Tab, .rah-badge.err contrast >= 4.5 on light & dark, Korean wrapping & spellcheck',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  async () => {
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

async function waitForCondition(predicate, timeoutMs = 4000, intervalMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return predicate();
}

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
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 3) consoleErrors.push(String(message || ''));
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
        } catch (_e) {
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
      } catch (_e) {
        childHasTitle.push(false);
      }
    }

    // 2. Load light #ffffff page, inject content script in Isolated World 998
    async function measureTheme(pathName) {
      step = 'measureTheme:' + pathName;
      await win.loadURL(ATTACKER_BASE + pathName);
      await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: CONTENT_SCRIPT }]).catch((csErr) => {
        throw new Error('CONTENT_SCRIPT_FAILED: ' + (csErr && csErr.message ? csErr.message : String(csErr)));
      });
      await waitForCondition(async () => {
        const ready = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
          code: \`(() => {
            const host = document.getElementById('remote-addon-host-drawer-root');
            const sr = host && host.shadowRoot;
            const badge = sr && sr.querySelector('.rah-badge.err');
            return Boolean(badge && !badge.hasAttribute('hidden'));
          })()\`,
        }]);
        return ready;
      }, 8000, 15);
      return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          const host = document.getElementById('remote-addon-host-drawer-root');
          const sr = host && host.shadowRoot;
          if (!sr) return { ok: false, reason: 'NO_SHADOW' };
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
          const pageBg = parseRgba(getComputedStyle(document.body).backgroundColor);
          const pill = sr.querySelector('.rah-pill');
          const badge = sr.querySelector('.rah-badge.err');
          const drawer = sr.querySelector('#rah-drawer-panel');
          const pillBg = blend(parseRgba(getComputedStyle(pill).backgroundColor), pageBg);
          const badgeBg = blend(parseRgba(getComputedStyle(badge).backgroundColor), pillBg);
          const badgeFg = parseRgba(getComputedStyle(badge).color);
          const drawerStyle = getComputedStyle(drawer);
          const netInputs = Array.from(sr.querySelectorAll('.rah-net-input')).map((el) => ({
            type: el.getAttribute('type'),
            spellcheck: el.getAttribute('spellcheck'),
          }));
          return {
            ok: true,
            badgeText: badge.textContent,
            badgeHidden: badge.hasAttribute('hidden'),
            badgeBg,
            badgeFg,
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
    // Click open the Bridge tab after opening drawer so all .rah-net-input elements are populated
    // (also check addons tab already has one if userApprovedHttps is set — err addon failed so Bridge tab holds 3!)

    // 3. Trusted Tab Focus Trap check on open drawer (with hidden tab panes present)
    step = 'open-drawer';
    win.showInactive();
    win.webContents.focus();
    // Ensure drawer internal isOpen flag is true via trusted CDP click on pill first
    await waitForCondition(async () => {
      return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          const sr = document.getElementById('remote-addon-host-drawer-root')?.shadowRoot;
          const pill = sr && sr.querySelector('.rah-pill');
          if (!pill) return false;
          const r = pill.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })()\`,
      }]);
    }, 8000, 15);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const host = document.getElementById('remote-addon-host-drawer-root');
        const sr = host.shadowRoot;
        sr.querySelector('#rah-drawer-panel').setAttribute('hidden', 'true');
        sr.querySelector('[data-rah-backdrop="1"]').setAttribute('hidden', 'true');
        sr.querySelector('.rah-shell').setAttribute('data-open', 'false');
        const pill = sr.querySelector('.rah-pill');
        const r = pill.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()\`,
    }]).then(async (pt) => {
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: pt.x,
        y: pt.y,
      });
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: pt.x,
        y: pt.y,
        button: 'left',
        clickCount: 1,
      });
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: pt.x,
        y: pt.y,
        button: 'left',
        clickCount: 1,
      });
      await waitForCondition(async () => {
        return win.webContents.executeJavaScriptInIsolatedWorld(998, [{
          code: \`(() => {
            const sr = document.getElementById('remote-addon-host-drawer-root')?.shadowRoot;
            const drawer = sr && sr.querySelector('#rah-drawer-panel');
            return Boolean(drawer && !drawer.hasAttribute('hidden'));
          })()\`,
        }]);
      }, 8000, 15);
    });
    step = 'focus-trap';
    const bridgeInputs = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        return Array.from(sr.querySelectorAll('.rah-net-input')).map((el) => ({
          type: el.getAttribute('type'),
          spellcheck: el.getAttribute('spellcheck'),
        }));
      })()\`,
    }]);
    const prepFocusLast = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const drawer = sr.querySelector('#rah-drawer-panel');
        const isOpen = !drawer.hasAttribute('hidden');
        const all = Array.from(drawer.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), summary, a[href], [tabindex]:not([tabindex="-1"])'));
        const visible = all.filter((el) => !el.closest('[hidden]') && el.getClientRects().length > 0);
        const first = visible[0];
        const last = visible[visible.length - 1];
        last.focus();
        return {
          isOpen,
          allCount: all.length,
          visibleCount: visible.length,
          firstDesc: (first.getAttribute('data-rah-lang') || first.getAttribute('data-rah-close') || first.className),
          lastDesc: (last.getAttribute('data-rah-tab') || last.getAttribute('data-rah-close') || last.getAttribute('data-rah-lang') || last.className),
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
          const desc = active ? (active.getAttribute('data-rah-tab') || active.getAttribute('data-rah-close') || active.getAttribute('data-rah-lang') || active.className) : null;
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
          activeDesc: active ? (active.getAttribute('data-rah-tab') || active.getAttribute('data-rah-close') || active.getAttribute('data-rah-lang') || active.className) : null,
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
      bridgeInputs,
      prepFocusLast,
      afterTabForward,
      afterTabBack,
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
      const args = [runnerPath];
      if (process.platform === 'linux') {
        args.unshift('--no-sandbox', '--disable-gpu');
      }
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

      // Badge contrast >= 4.5 on both light #ffffff and dark #0d1117
      assert.equal(out.light.ok, true);
      assert.equal(out.light.badgeHidden, false, 'Error badge must be visible');
      assert.ok(out.light.contrast >= 4.5, `Light contrast too low: ${out.light.contrast}`);
      assert.equal(out.dark.ok, true);
      assert.ok(out.dark.contrast >= 4.5, `Dark contrast too low: ${out.dark.contrast}`);

      // CSS Korean wrapping + spellcheck="false"
      assert.equal(out.light.wordBreak, 'keep-all');
      assert.equal(out.light.overflowWrap, 'break-word');
      const checkedInputs = out.light.netInputs.length >= 1 ? out.light.netInputs : out.bridgeInputs;
      assert.ok(checkedInputs.length >= 1, 'Expected at least 1 .rah-net-input in drawer');
      for (const inp of checkedInputs) {
        assert.equal(inp.spellcheck, 'false');
      }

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
  }
);

test(
  'v6.0.5 (Real Chromium): about:blank iframe cross-realm promise-safe blocks all 10 poisoned built-in prototypes with zero node:vm',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  async () => {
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
    await win.loadURL('about:blank');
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
      const args = [runnerPath];
      if (process.platform === 'linux') {
        args.unshift('--no-sandbox', '--disable-gpu');
      }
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
  }
);
