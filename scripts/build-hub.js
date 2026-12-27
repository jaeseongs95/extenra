'use strict';

/**
 * Deterministic GitHub Pages 1-Click Hub & Curated All-in-One Userscript Builder (v6.0.0).
 *
 * - Builds static 1-Click Hub (`docs/hub/index.html`, `docs/hub/hub.js`, `docs/hub/hub-manifest.json`).
 * - Zero inline `<script>` tags (external `hub.js` only, clean CSP compatibility).
 * - Automatically detects Desktop vs. Remote Web vs. Safari and routes Safari users
 *   exclusively to the Official Curated All-in-One `.user.js` (no external `@require #sha256=` SRI
 *   dependency until Safari Userscripts SRI support is empirically verified).
 * - Provides `buildCuratedAllInOneUserscript(...)` that wraps packed addons with:
 *   1. `drawerShadowMode: 'closed'` Shadow DOM isolation, and
 *   2. `GM_*` closure shadowing around every plugin module's `registerModules(defineJs, defineJson)`
 *      body so plugins cannot bypass `AddonContextV3.net` or `storage`.
 * - `--check` mode verifies byte-exact equality against committed `docs/hub/`.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SHADOW_MODES, BUILD_MODES } = require('../src/core/domain-enums');
const {
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
} = require('../src/profiles/antigravity-remote-web');
const {
  buildRemoteRuntimeBundleSource,
  buildHostLibrarySource,
  buildAutoBootSnippet,
  normalizeConnectHosts,
  normalizeUpdateBaseUrl,
  sanitizeUserscriptHeaderValue,
  verifyRemoteBundleAst,
} = require('./build-remote');
const { scanPublicHygiene } = require('./build-runtime');
const { isUnsafePlatformPath, hasUnsafeAncestorDirectory } = require('../src/adapters/fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_HUB_DIR = path.join(REPO_ROOT, 'docs', 'hub');
const DEFAULT_RELEASE_BASE = 'https://github.com/jaeseongs95/extenra/releases/latest/download';
const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function escapeHtml(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function validateHubVersion(rawVersion) {
  const clean = typeof rawVersion === 'string' ? rawVersion.trim() : '';
  if (!clean || clean.length > 128 || !STRICT_SEMVER_RE.test(clean)) {
    throw new Error('ERR_INVALID_HOST_PACKAGE_VERSION');
  }
  return clean;
}

function toLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function sha256Hex(data) {
  return crypto.hash('sha256', data, 'hex');
}

function readHostVersion(pkgPath = path.join(REPO_ROOT, 'package.json')) {
  const raw = fs.readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(raw);
  if (!pkg || typeof pkg.version !== 'string' || !pkg.version.trim()) {
    throw new Error('ERR_INVALID_HOST_PACKAGE_VERSION');
  }
  return pkg.version.trim();
}

/**
 * Builds the validated `// ==UserScript==` metadata header for the Official Curated All-in-One bundle.
 *
 * @param {{ profile?: Record<string, unknown>, connectHosts?: string[], version?: string, updateBaseUrl?: string, bundleName?: string }} [options]
 * @returns {string}
 */
function buildCuratedAllInOneMetaHeader({
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  connectHosts = [],
  version,
  updateBaseUrl = DEFAULT_RELEASE_BASE,
  bundleName = 'Extenra — Curated All-in-One',
} = {}) {
  const browserProfile = toBrowserRemoteWebProfile(profile);
  const safeBundleName = sanitizeUserscriptHeaderValue(bundleName, 'bundleName');
  const resolvedVersion = version === undefined ? readHostVersion() : typeof version === 'string' ? version.trim() : '';
  if (!resolvedVersion) {
    throw new Error('ERR_INVALID_HOST_PACKAGE_VERSION');
  }
  const safeVersion = sanitizeUserscriptHeaderValue(resolvedVersion, 'version', { maxLen: 128 });
  const safeUpdateBaseUrl = normalizeUpdateBaseUrl(updateBaseUrl) || DEFAULT_RELEASE_BASE;
  const safeConnects = normalizeConnectHosts(connectHosts);
  const matchLines = (browserProfile.allowedOrigins || []).map(
    (o) => `// @match        ${sanitizeUserscriptHeaderValue(o, 'matchOrigin')}/*`
  );
  const grants = ['GM_getValue', 'GM_setValue', 'GM_deleteValue'];
  if (safeConnects.length > 0) grants.push('GM_xmlhttpRequest');

  const headerLines = [
    '// ==UserScript==',
    `// @name         ${safeBundleName}`,
    '// @namespace    https://github.com/jaeseongs95/extenra',
    `// @version      ${safeVersion}`,
    '// @description  Official Curated All-in-One Remote Web Userscript (closed Shadow DOM, GM_* closure shadowing, Safari-compatible).',
    ...matchLines,
    '// @run-at       document-idle',
    '// @inject-into  content',
    ...grants.map((g) => `// @grant        ${g}`),
    ...safeConnects.map((h) => `// @connect      ${h}`),
    `// @updateURL    ${safeUpdateBaseUrl}/antigravity-curated-all-in-one.meta.js`,
    `// @downloadURL  ${safeUpdateBaseUrl}/antigravity-curated-all-in-one.user.js`,
    '// ==/UserScript==',
    '',
  ];
  return toLf(headerLines.join('\n'));
}

/**
 * Builds an Official Curated All-in-One `.user.js` bundle with host library and curated addons
 * (closed Shadow DOM, strict `GM_*` closure shadowing, Safari-compatible).
 *
 * @param {{ profile?: Record<string, unknown>, packedAddons?: Array<Record<string, unknown>>, connectHosts?: string[], version?: string, updateBaseUrl?: string, bundleName?: string }} [options]
 * @returns {string}
 */
function buildCuratedAllInOneUserscript({
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  packedAddons = [],
  connectHosts = [],
  version = readHostVersion(),
  updateBaseUrl = DEFAULT_RELEASE_BASE,
  bundleName = 'Extenra — Curated All-in-One',
} = {}) {
  const header = buildCuratedAllInOneMetaHeader({
    profile,
    connectHosts,
    version,
    updateBaseUrl,
    bundleName,
  });

  // GM_* & unsafeWindow closure shadowing and global masking are enforced centrally by
  // buildRemoteRuntimeBundleSource (serializePackedAddonLiteral + captureAndMaskGm).
  const runtimeSource = buildRemoteRuntimeBundleSource({
    profile,
    packedAddons: Array.isArray(packedAddons) ? packedAddons : [],
    drawerShadowMode: SHADOW_MODES.CLOSED,
  });

  // Append auto-boot snippet so installing the Curated All-in-One bundle boots automatically,
  // and verify the complete output with the Acorn AST security gate.
  const out = toLf(header + runtimeSource + buildAutoBootSnippet());
  const astRes = verifyRemoteBundleAst(out, { isHostBundle: true });
  if (!astRes.ok) {
    throw new Error(`CURATED_BUNDLE_AST_VIOLATIONS:${JSON.stringify(astRes.violations)}`);
  }
  const hygieneViolations = scanPublicHygiene(out, 'antigravity-curated-all-in-one.user.js');
  if (hygieneViolations.length > 0) {
    throw new Error(`CURATED_BUNDLE_PUBLIC_HYGIENE_VIOLATIONS:${JSON.stringify(hygieneViolations)}`);
  }
  return out;
}

/**
 * Calls `fs.lstatSync` and returns `null` only for `ENOENT`/`ENOTDIR`.
 *
 * @param {string} filePath
 * @returns {object | null}
 */
function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (statErr) {
    if (!statErr || (statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR')) throw statErr;
    return null;
  }
}

function writeFileAtomicLf(filePath, content) {
  if (typeof filePath !== 'string' || !filePath || isUnsafePlatformPath(filePath)) {
    throw new Error('ERR_UNSAFE_HUB_OUTPUT_PATH');
  }
  const resolved = path.resolve(filePath);
  if (hasUnsafeAncestorDirectory(resolved)) {
    throw new Error('ERR_UNSAFE_HUB_OUTPUT_PATH');
  }
  const existing = lstatOrNull(resolved);
  if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink > 1)) {
    throw new Error('ERR_UNSAFE_HUB_OUTPUT_PATH');
  }
  const parentDir = path.dirname(resolved);
  fs.mkdirSync(parentDir, { recursive: true });
  const data = toLf(content);
  const tmpPath = path.join(
    parentDir,
    `.${path.basename(resolved)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  );
  let fd = null;
  try {
    const flags = (fs.constants.O_WRONLY || 0) | (fs.constants.O_CREAT || 0) | (fs.constants.O_EXCL || 0);
    fd = fs.openSync(tmpPath, flags, 0o644);
    fs.writeFileSync(fd, data, 'utf8');
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          process.stderr.write(`[build-hub] cleanup closeSync warning: ${closeErr.message || String(closeErr)}\n`);
        }
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch (unlinkErr) {
      if (unlinkErr && unlinkErr.code !== 'ENOENT') {
        process.stderr.write(`[build-hub] cleanup unlinkSync warning: ${unlinkErr.message || String(unlinkErr)}\n`);
      }
    }
    throw err;
  }
}

/**
 * Generates deterministic GitHub Pages hub files (`index.html`, `hub.js`, `hub-manifest.json`).
 *
 * @param {{ version?: string, releaseBaseUrl?: string, hostLibSha256?: string | null }} [options]
 * @returns {Record<string, string>}
 */
function buildHubFiles({
  version = readHostVersion(),
  releaseBaseUrl = DEFAULT_RELEASE_BASE,
  hostLibSha256 = null,
} = {}) {
  const safeVersion = validateHubVersion(version);
  const safeReleaseBaseUrl = normalizeUpdateBaseUrl(releaseBaseUrl);
  if (!safeReleaseBaseUrl) {
    throw new Error('ERR_INVALID_HUB_RELEASE_BASE_URL');
  }
  let resolvedHostLibSha256;
  if (hostLibSha256 !== null && hostLibSha256 !== undefined) {
    if (typeof hostLibSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(hostLibSha256.trim())) {
      throw new Error('ERR_INVALID_HUB_HOST_LIB_SHA256');
    }
    resolvedHostLibSha256 = hostLibSha256.trim().toLowerCase();
  } else {
    resolvedHostLibSha256 = sha256Hex(buildHostLibrarySource());
  }
  const hostLibUrl = `${safeReleaseBaseUrl}/antigravity-remote-host.lib.js#sha256=${resolvedHostLibSha256}`;
  const curatedUrl = `${safeReleaseBaseUrl}/antigravity-curated-all-in-one.user.js`;
  const hostOnlyUrl = `${safeReleaseBaseUrl}/antigravity-remote-host.user.js`;
  const desktopInstallCmd = 'node bin/addon-host.js --install';
  const desktopReconcileCmd = 'node bin/addon-host.js --reconcile --handoff --relaunch';
  const htmlVersion = escapeHtml(safeVersion);
  const htmlHostLibUrl = escapeHtml(hostLibUrl);
  const htmlCuratedUrl = escapeHtml(curatedUrl);
  const htmlHostOnlyUrl = escapeHtml(hostOnlyUrl);
  const htmlDesktopInstallCmd = escapeHtml(desktopInstallCmd);
  const htmlDesktopReconcileCmd = escapeHtml(desktopReconcileCmd);

  const manifest = {
    schemaVersion: 1,
    hostVersion: safeVersion,
    releaseBaseUrl: safeReleaseBaseUrl,
    safariRequiresCuratedBundle: true,
    channels: {
      curatedAllInOne: {
        id: 'curated-all-in-one',
        title: 'Official Curated All-in-One (.user.js)',
        url: curatedUrl,
        shadowMode: SHADOW_MODES.CLOSED,
        gmClosureShadowing: true,
        requiresExternalSri: false,
        safariSupported: true,
      },
      modularHostLib: {
        id: 'modular-host-lib',
        title: 'Modular @require Host Library (SRI-Pinned)',
        url: hostLibUrl,
        hostLibSha256: resolvedHostLibSha256,
        requiresExternalSri: true,
        safariSupported: false,
      },
      hostOnlyUserscript: {
        id: 'host-only-userscript',
        title: 'Host-Only Remote Web Userscript (.user.js)',
        url: hostOnlyUrl,
        safariSupported: true,
      },
      desktopCli: {
        installCommand: desktopInstallCmd,
        reconcileCommand: desktopReconcileCmd,
      },
    },
  };

  const styleCss = toLf(`
    :root {
      color-scheme: dark light;
      --bg: #0d1117;
      --surface: #161b22;
      --border: rgba(240, 246, 252, 0.14);
      --text: #f0f6fc;
      --muted: #8b949e;
      --accent: #38bdf8;
      --accent-fg: #082f49;
      --warn-bg: rgba(251, 191, 36, 0.14);
      --warn-fg: #fbbf24;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f8fafc;
        --surface: #ffffff;
        --border: rgba(15, 23, 42, 0.14);
        --text: #0f172a;
        --muted: #475569;
        --accent: #0369a1;
        --accent-fg: #ffffff;
        --warn-bg: rgba(180, 83, 9, 0.1);
        --warn-fg: #92400e;
      }
    }
    * { box-sizing: border-box; }
    [hidden], .card[hidden], .notice[hidden] { display: none !important; }
    body {
      margin: 0;
      padding: 32px 20px;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
      word-break: keep-all;
      overflow-wrap: break-word;
    }
    main { max-width: 840px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    h1, h2 { margin: 0; }
    p { margin: 0; color: var(--muted); }
    .badge {
      display: inline-block;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: rgba(56, 189, 248, 0.16);
      color: var(--accent);
      width: fit-content;
    }
    .notice {
      padding: 12px 14px;
      border-radius: 8px;
      background: var(--warn-bg);
      color: var(--warn-fg);
      font-size: 13px;
    }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; }
    a.btn, button.btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 40px;
      padding: 8px 16px;
      border-radius: 8px;
      font-weight: 600;
      font-size: 14px;
      text-decoration: none;
      cursor: pointer;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--text);
    }
    a.btn.primary {
      background: var(--accent);
      color: var(--accent-fg);
      border-color: transparent;
    }
    a.btn:focus-visible, button.btn:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.01ms !important;
        transition-duration: 0.01ms !important;
        scroll-behavior: auto !important;
      }
    }
    a.btn[aria-disabled="true"] {
      opacity: 0.45;
      pointer-events: none;
    }
    pre {
      margin: 0;
      padding: 12px;
      border-radius: 8px;
      background: rgba(127, 127, 127, 0.12);
      overflow-x: auto;
      font-size: 13px;
    }
  `);
  const styleSha256Base64 = crypto.createHash('sha256').update(styleCss, 'utf8').digest('base64');
  const cspMeta = `default-src 'none'; script-src 'self'; style-src 'sha256-${styleSha256Base64}'; base-uri 'none'; form-action 'none'`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="${cspMeta}" />
  <title>Extenra — 1-Click Install Hub (v${htmlVersion})</title>
  <style>${styleCss}</style>
</head>
<body>
  <main>
    <header class="card">
      <span class="badge" id="hub-env-badge">Detecting environment...</span>
      <h1>Extenra — 1-Click Install Hub</h1>
      <p>API-First AddonManifest.v4 Host Framework (v${htmlVersion}) for Desktop &amp; Remote Web.</p>
      <div class="notice" id="hub-safari-notice" hidden>
        Safari detected: External <code>@require #sha256=</code> SRI links are hidden on Safari until Userscripts SRI support is verified. Use the Official Curated All-in-One <code>.user.js</code> bundle below.
      </div>
    </header>

    <section class="card" id="hub-remote-curated">
      <h2>1. Remote Web — Official Curated All-in-One (Recommended)</h2>
      <p>Single self-contained <code>.user.js</code> with closed Shadow DOM, <code>GM_*</code> closure shadowing, and zero external <code>@require</code> dependencies. Works on Safari (iOS/iPadOS/macOS), Violentmonkey, and Tampermonkey.</p>
      <div class="actions">
        <a class="btn primary" id="btn-curated-install" href="${htmlCuratedUrl}">Install Curated All-in-One (.user.js)</a>
        <a class="btn" id="btn-host-only-install" href="${htmlHostOnlyUrl}">Install Host-Only (.user.js)</a>
      </div>
    </section>

    <section class="card" id="hub-remote-modular">
      <h2>2. Remote Web — Modular SRI-Pinned @require (Chromium / Firefox)</h2>
      <p>For Violentmonkey / Tampermonkey users installing individual modular addon Userscripts pinned via SHA-256 SRI.</p>
      <div class="actions">
        <a class="btn" id="btn-modular-lib" href="${htmlHostLibUrl}">Download SRI-Pinned Host Library</a>
      </div>
    </section>

    <section class="card" id="hub-desktop">
      <h2>3. Native Desktop App (Windows / macOS / Linux)</h2>
      <p>Install or recover the native Desktop host after an app auto-update without losing addons or trust pins (run from the cloned Extenra repository).</p>
      <pre><code>${htmlDesktopInstallCmd}
${htmlDesktopReconcileCmd}</code></pre>
    </section>
  </main>
  <script src="./hub.js" defer></script>
</body>
</html>
`;

  const hubJs = `'use strict';
(function initAddonHub() {
  function detectBrowserEnv(ua) {
    const s = String(ua || '');
    // iOS Chromium/Firefox/Edge (CriOS/FxiOS/EdgiOS) share WebKit Userscripts constraints,
    // so they intentionally stay routed to the Safari-safe Curated All-in-One channel.
    const isSafari = /Safari\\//i.test(s) && !/Chrome\\/|Chromium\\/|Edg\\/|Firefox\\/|OPR\\//i.test(s);
    const isMobile = /iPhone|iPad|iPod|Android/i.test(s);
    return { isSafari, isMobile };
  }

  function applyHubRouting(doc, nav) {
    const env = detectBrowserEnv(nav && nav.userAgent);
    const badge = doc.getElementById('hub-env-badge');
    const safariNotice = doc.getElementById('hub-safari-notice');
    const modularSection = doc.getElementById('hub-remote-modular');
    const modularBtn = doc.getElementById('btn-modular-lib');

    if (badge) {
      badge.textContent = env.isSafari
        ? 'Safari detected — Curated All-in-One Recommended'
        : env.isMobile
          ? 'Mobile browser detected — Remote Web Ready'
          : 'Desktop / Chromium / Firefox — All Channels Available';
    }
    if (env.isSafari) {
      if (safariNotice) safariNotice.removeAttribute('hidden');
      if (modularSection) {
        modularSection.setAttribute('hidden', '');
        modularSection.setAttribute('aria-hidden', 'true');
      }
      if (modularBtn) {
        modularBtn.setAttribute('aria-disabled', 'true');
        modularBtn.setAttribute('aria-hidden', 'true');
        modularBtn.setAttribute('tabindex', '-1');
        if (typeof modularBtn.removeAttribute === 'function') modularBtn.removeAttribute('href');
      }
    }
    return env;
  }

  if (typeof document !== 'undefined' && typeof navigator !== 'undefined') {
    applyHubRouting(document, navigator);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { detectBrowserEnv, applyHubRouting };
  }
})();
`;

  return {
    'index.html': toLf(html),
    'hub.js': toLf(hubJs),
    'hub-manifest.json': toLf(JSON.stringify(manifest, null, 2) + '\n'),
  };
}

/**
 * Writes generated hub files into `targetDir` with LF line endings.
 *
 * @param {string} [targetDir=DEFAULT_HUB_DIR]
 * @param {{ version?: string, releaseBaseUrl?: string, hostLibSha256?: string | null }} [opts={}]
 * @returns {{ ok: boolean, targetDir: string, files: string[] }}
 */
function buildHubToDir(targetDir = DEFAULT_HUB_DIR, opts = {}) {
  if (typeof targetDir !== 'string' || !targetDir || isUnsafePlatformPath(targetDir)) {
    throw new Error('ERR_UNSAFE_HUB_OUTPUT_PATH');
  }
  const resolvedDir = path.resolve(targetDir);
  if (hasUnsafeAncestorDirectory(resolvedDir)) {
    throw new Error('ERR_UNSAFE_HUB_OUTPUT_PATH');
  }
  const dirStat = lstatOrNull(resolvedDir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) {
    throw new Error('ERR_UNSAFE_HUB_OUTPUT_PATH');
  }
  const files = buildHubFiles(opts);
  fs.mkdirSync(resolvedDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    writeFileAtomicLf(path.join(resolvedDir, rel), content);
  }
  return { ok: true, targetDir, files: Object.keys(files).sort((a, b) => (a < b ? -1 : Number(a > b))) };
}

function main() {
  const cliArgs = process.argv.slice(2);
  let checkOnly = false;
  for (const arg of cliArgs) {
    if (arg === '--check') checkOnly = true;
    else throw new Error(`ERR_UNKNOWN_CLI_FLAG:${arg}`);
  }
  const files = buildHubFiles();
  const hygieneViolations = [];
  for (const [rel, content] of Object.entries(files)) {
    hygieneViolations.push(...scanPublicHygiene(content, `docs/hub/${rel}`));
  }
  if (hygieneViolations.length > 0) {
    process.stderr.write(`HUB_PUBLIC_HYGIENE_VIOLATIONS:\n${JSON.stringify(hygieneViolations)}\n`);
    process.exitCode = 1;
    return;
  }
  if (checkOnly) {
    const diffs = [];
    for (const [rel, expected] of Object.entries(files)) {
      const full = path.join(DEFAULT_HUB_DIR, rel);
      const st = lstatOrNull(full);
      if (!st || st.isSymbolicLink() || !st.isFile()) {
        diffs.push(`MISSING docs/hub/${rel}`);
      } else {
        const actual = toLf(fs.readFileSync(full, 'utf8'));
        if (sha256Hex(actual) !== sha256Hex(expected)) {
          diffs.push(`DRIFT docs/hub/${rel}`);
        }
      }
    }
    if (diffs.length > 0) {
      process.stderr.write(`HUB_DRIFT_DETECTED:\n${diffs.join('\n')}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(JSON.stringify({ ok: true, mode: BUILD_MODES.CHECK, fileCount: Object.keys(files).length }) + '\n');
    return;
  }
  fs.mkdirSync(DEFAULT_HUB_DIR, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    writeFileAtomicLf(path.join(DEFAULT_HUB_DIR, rel), content);
  }
  process.stdout.write(JSON.stringify({ ok: true, mode: BUILD_MODES.BUILD, fileCount: Object.keys(files).length }) + '\n');
}

if (require.main === module) {
  main();
}

module.exports = {
  DEFAULT_HUB_DIR,
  readHostVersion,
  buildCuratedAllInOneMetaHeader,
  buildCuratedAllInOneUserscript,
  buildHubFiles,
  buildHubToDir,
};
