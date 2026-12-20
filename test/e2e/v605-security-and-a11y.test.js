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

app.whenReady().then(async () => {
  let win = null;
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
    win.webContents.debugger.attach('1.3');
    const failedLoads = [];
    win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) failedLoads.push({ errorCode, errorDescription, validatedURL });
    });

    // 1. Cross-origin iframe clickjacking check
    await win.loadURL(ATTACKER_BASE + '/frame-test');
    await new Promise((r) => setTimeout(r, 350));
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
      await win.loadURL(ATTACKER_BASE + pathName);
      await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: CONTENT_SCRIPT }]).catch((csErr) => {
        throw new Error('CONTENT_SCRIPT_FAILED: ' + (csErr && csErr.message ? csErr.message : String(csErr)));
      });
      await new Promise((r) => setTimeout(r, 250));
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
    win.showInactive();
    win.webContents.focus();
    const trapSetup = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const host = document.getElementById('remote-addon-host-drawer-root');
        const sr = host.shadowRoot;
        const shell = sr.querySelector('.rah-shell');
        const backdrop = sr.querySelector('[data-rah-backdrop="1"]');
        const drawer = sr.querySelector('#rah-drawer-panel');
        const pill = sr.querySelector('.rah-pill');
        shell.setAttribute('data-open', 'true');
        pill.setAttribute('aria-expanded', 'true');
        backdrop.removeAttribute('hidden');
        drawer.removeAttribute('hidden');
        const all = Array.from(drawer.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), summary, a[href], [tabindex]:not([tabindex="-1"])'));
        const visible = all.filter((el) => !el.closest('[hidden]') && el.getClientRects().length > 0);
        visible[visible.length - 1].focus();
        return {
          allCount: all.length,
          visibleCount: visible.length,
          firstId: visible[0].getAttribute('data-rah-lang') || visible[0].className,
          lastId: visible[visible.length - 1].getAttribute('data-rah-tab') || visible[visible.length - 1].className,
        };
      })()\`,
    }]);
    // Ensure drawer internal isOpen flag is true via trusted click on pill first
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
      win.webContents.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 120));
    });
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
          lastFocused: sr.activeElement === last,
        };
      })()\`,
    }]);
    await sendCdpTab(win.webContents, false);
    await new Promise((r) => setTimeout(r, 80));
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
    await new Promise((r) => setTimeout(r, 80));
    const afterTabBack = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const sr = document.getElementById('remote-addon-host-drawer-root').shadowRoot;
        const drawer = sr.querySelector('#rah-drawer-panel');
        const active = sr.activeElement;
        return {
          insideDrawer: !!(active && drawer.contains(active)),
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
      trapSetup,
      prepFocusLast,
      afterTabForward,
      afterTabBack,
    }) + '\\n');

    win.destroy();
    app.exit(0);
  } catch (err) {
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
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
    } finally {
      if (lanSrv) await lanSrv.close('test_done');
      if (attackerSrv) await new Promise((r) => attackerSrv.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);
