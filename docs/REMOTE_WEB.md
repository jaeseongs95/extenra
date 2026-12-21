# Remote Web Host (`antigravity-remote-web`)

**English** | [한국어](REMOTE_WEB.ko.md) · [Documentation Index](guide.md)

**Extenra** (`@extenra/host`, CLI `extenra`) delivers a **universal Remote Web Host** (`antigravity-remote-web`) built directly on top of the shared renderer kernel (`src/runtime/renderer/kernel.js`) and `HostBridgePort` contract.

Its primary design goal is **1-click public HTTPS installation and multi-addon coexistence across every device and network (LTE/5G, work/travel devices, zero private IP or home PC required)**. Any compliant `AddonManifest.v4` modular renderer plugin can publish its own standalone HTTPS `@require` Userscript using `addon-host --build-addon-userscript`.

## Delivery Matrix (Public HTTPS Primary)

| Method | Network Requirement | Install Flow | Best For |
| --- | --- | --- | --- |
| **Primary: Public HTTPS Per-Addon `.user.js` (`@require`)** | **Anywhere** (LTE/5G, external PC/mobile, home PC off) | 1-click `.user.js` HTTPS link on each addon's GitHub Release (auto-updating) | **Universal cross-device usage** (multi-sandbox coexistence in one drawer) |
| **Secondary: Portable Single-File `.user.js`** | **Anywhere after import** (no PC needed) | Run `addon-host --build-remote`, transfer `antigravity-remote.user.js` once via cloud/messenger and import | Private/local unpublished addons |
| **Optional Helper: Same-Wi-Fi LAN QR (`--serve-remote`)** | **Same Wi-Fi + open firewall only** (private IP) | Ephemeral LAN copy helper for local phone transfer | Quick local copy on same router |
| **Secondary Desktop Fallback: Unpacked MV3 Extension** | Local desktop Chromium only | Load `remote-dist/extension/` via `chrome://extensions` (`world: "ISOLATED"`) | Desktop Chrome/Edge without Userscript manager |

## Platform Support Matrix

| Platform / Browser | Recommended Userscript Manager | Notes & Honest Caveats |
| --- | --- | --- |
| **iOS / iPadOS Safari** | **Userscripts** (free open-source App Store extension) | Runs as a Safari Web Extension. *Standalone Home-Screen PWA web apps on iOS do not execute Safari extensions.* |
| **Android Firefox / Edge** | **Violentmonkey** (Firefox) / **Tampermonkey** (Edge) | Installable from official mobile add-on stores. *Stock Android Chrome does not support extensions or Userscripts.* |
| **macOS / Windows / Linux Browsers** (Chrome, Edge, Firefox, Safari, Brave, Arc) | **Violentmonkey / Tampermonkey / Userscripts** | Isolated execution via `@inject-into content`, `GM_getValue`/`GM_setValue` persistence, HTTPS `@updateURL`/`@downloadURL` auto-updates, and multi-sandbox coexistence in one drawer. |

> **Verification boundary**: Authenticated post-login DOM selectors and in-browser external translation API CORS behavior depend on a live signed-in session.

## Unified Remote Host Bridge (`v3.1.0+`)

To route `ctx.settingsBridge`, `ctx.configBridge`, and trusted `localLoopback` `ctx.net.fetch` calls from Remote Web to your Desktop Native Host without per-plugin URL/token UIs:
1. Enable **Remote Host Bridge** in Desktop **Settings → Addon Manager** (default off, `127.0.0.1:19384`, CSPRNG 256-bit Bearer token in reserved `remote-bridge.json`, strict `Origin` CORS + Chrome PNA preflight).
2. For external/mobile devices, terminate HTTPS in front using your preferred self-hosted method and enter that `https://...` URL in **Public HTTPS URL**:
   - **Home Router**: Port Forwarding (`443`) + DDNS + HTTPS Reverse Proxy (e.g. Caddy `reverse_proxy 127.0.0.1:19384`, Nginx Proxy Manager, or Synology NAS). Never expose plain HTTP externally.
   - **Cloudflare Tunnel**: `cloudflared tunnel --url http://127.0.0.1:19384`
   - **Tailscale Funnel**: `tailscale funnel 19384`
3. Copy the 1-line Pairing Code (`ag-bridge-v1:...`) and paste it once into the Remote Web Drawer **Host Bridge** tab (tab index 3).
4. **Mobile Userscript Auto-Update**: Click **Copy Auto-Update Install URL** in the same Remote Host Bridge card and open it once in your mobile browser (e.g., Violentmonkey on Android Firefox). The bridge serves `.meta.js` and `.user.js` over HTTPS with a dedicated read-only bundle token and dynamically injects `@updateURL`, `@downloadURL`, and a monotonic `@version` backed by the built bundle timestamp so rebuilds auto-update without re-transferring files.

## Architecture & SOLID Boundaries

- **Host Profile (`src/profiles/antigravity-remote-web.js`)**:
  - `id`: `'antigravity-remote-web'`
  - `compatibleHostProfiles`: `['antigravity-desktop']`
  - `supportedCapabilities`: `['renderer']`
  - `allowedOrigins`: `['https://antigravity.google.com']`
  - `trustedTypesPolicyName`: `'antigravity-remote-addon-host'`
  - `excludeOfflineConfigBridge`: `true`
  - All Antigravity-specific origins, namespaces, UI anchor selectors, and default release base URLs live exclusively in this profile.
- **Vendor-Neutral Browser & Delivery Adapter (`src/adapters/remote-web/`)**:
  - `origin-guard.js`: Fail-closed origin allowlist (blocks non-HTTPS schemes, credentials, lookalike domains, `about:`, `data:`, `javascript:`, `file:`).
  - `trusted-types-guard.js`: Scoped TrustedTypes policy forbidding `default` / `dompurify` / `angular` and unconditionally rejecting HTML string sinks.
  - `dom-guard.js`: Zero-HTML-sink DOM helpers (`createElement`, `textContent`, Shadow DOM container factory).
  - `remote-host-bridge.js`: Concrete `HostBridgePort` with isolated storage selection: `GM_getValue`/`GM_setValue`/`GM_deleteValue` (sync) or `GM.getValue`/`GM.setValue`/`GM.deleteValue` (async + `hydrateSettings()`) in userscripts, `chrome.storage.local` in MV3 extensions, or ephemeral in-memory storage (never falling back to page-accessible `window.localStorage` for bridge bearer tokens or allowlists).
  - `addon-collector.js`: Reuses `planAddonExecution`, `readVerifiedRendererBundle`, and Default-Deny `trust-policy.json` `rendererBundleSha256` verification while excluding desktop-only `configBridge` addons by default (`ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE`).
  - `remote-bootstrap.js`: Origin-gated browser bootstrap supporting both static packed addons and modular `@require` dynamic `registerAddon(descriptor)` addons, mounting a mobile-first closed Shadow DOM drawer (`44px` touch targets, `<= 640px` bottom sheet, `env(safe-area-inset-*)`, slotted multi-sandbox coexistence, clickable Settings Tabs & Quick Actions).
  - `qr-ascii.js` & `remote-lan-server.js`: Zero-dependency ISO/IEC 18004 QR code encoder and 128-bit random-token LAN HTTP transfer server (`--serve-remote`).

## Plugin Compatibility Rules

1. **Zero-Edit Auto-Inclusion**: Existing `AddonManifest.v4` renderer addons targeting `compatibility.hostProfile: "antigravity-desktop"` (or omitting `hostProfile`) are automatically included when packing for Remote Web.
2. **Desktop-Only `configBridge` Default Exclusion (`v2.7.0`)**:
   - Addons declaring `configBridge.scopes` (e.g. local `~/.gemini/config/mcp_config.json` managers) cannot access the local filesystem from a browser and are excluded by default (`ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE`).
   - Addons can opt in explicitly via `compatibility.hostProfiles: ["antigravity-remote-web"]` or CLI `--include-offline-config-bridge`.
3. **Explicit Opt-Out**: Addons declaring `compatibility.excludeHostProfiles: ["antigravity-remote-web"]`, omitting `"antigravity-remote-web"` from explicit `compatibility.hostProfiles`, or disabled in `remote-preferences.json` are excluded.
4. **Fail-Closed `mainHook` Handling**:
   - Dual-capability addons (`["renderer", "mainHook"]`) safely skip `mainHook` and load only their verified `rendererBundle`.
   - `mainHook`-only addons are rejected fail-closed (`ERR_UNSUPPORTED_HOST_CAPABILITY`).
5. **Trust Pinning**: Trusted addons (`trustLevel: "trusted"` or declaring `settingsBridge` / `configBridge` / `document-transform`) require matching SHA-256 approval in `trust-policy.json`.

## Modular Public HTTPS `@require` Addon Delivery & Multi-Sandbox Coexistence (`v2.8.0`)

`antigravity-remote-host.lib.js` is a standalone, 0-addon public HTTPS host library. Multiple independent Userscripts running in separate Userscript-manager sandboxes automatically coexist inside a **single unified closed Shadow DOM drawer (`#remote-addon-host-drawer-root`) and shared slot dock** while keeping each sandbox's `hostToken` and `GM_*` storage strictly isolated.

Any plugin repository can deterministically generate its own Acorn-AST-verified `<pluginId>.user.js` + `<pluginId>.meta.js` for GitHub Releases in one command:

```bash
node ./bin/addon-host.js --build-addon-userscript \
  --manifest path/to/addon-manifest.json \
  --plugin-dir path/to/plugin-root \
  --out-dir dist/userscript \
  --update-base-url https://github.com/<owner>/<repo>/releases/latest/download/
```

Optional flags:
- `--host-lib-url <https-url>`: Custom HTTPS `@require` host library URL (defaults to `https://github.com/jaeseongs95/extenra/releases/latest/download/antigravity-remote-host.lib.js`)
- `--connect <hostname>` (repeatable) + `--grant-xhr`: Declare strict `@connect` hostnames and `GM_xmlhttpRequest` when needed (wildcards `*` rejected)
- `--check`: Prove byte-exact determinism across two temporary builds with 0 AST violations

```js
// ==UserScript==
// @name         My Remote Addon
// @match        https://antigravity.google.com/*
// @run-at       document-idle
// @inject-into  content
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @require      https://github.com/jaeseongs95/extenra/releases/latest/download/antigravity-remote-host.lib.js
// ==/UserScript==

(function () {
  'use strict';
  const rt = globalThis.__addonHostRemoteRuntime;
  if (!rt) return;
  rt.registerAddon({
    pluginMeta: {
      schemaVersion: 4,
      pluginId: 'my-remote-addon',
      displayName: 'My Remote Addon',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      permissions: { ui: { settingsPages: true } },
    },
    entryKey: 'index.js',
    registerModules: function (defineJs, defineJson) {
      'use strict';
      defineJs(
        'index.js',
        function (module, exports, require, GM, GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_deleteValue, GM_listValues, GM_addStyle, GM_info, GM_openInTab, GM_registerMenuCommand, GM_notification, GM_download, GM_cookie, unsafeWindow, __addonHostRemoteRuntime) {
          'use strict';
          module.exports = function activate(ctx) {
            ctx.ui.registerSettingsPage({
              id: 'settings',
              title: 'My Addon Settings',
              schema: { type: 'stack', children: [{ type: 'text', text: 'Configured via AddonContextV3.' }] },
            });
          };
        }
      );
    },
  });
  rt.bootRemoteWebHost();
})();
```

## Building, LAN QR Transfer & Verification

### 1. Deterministic Host-Only Verification (CI-safe, zero personal data)

```bash
node scripts/build-remote.js --no-addons --check
```

### 2. Local Packing (Bundles Your Enabled Remote-Compatible Plugins)

```bash
node ./bin/addon-host.js --build-remote
```

Optional flags:

- `--out-dir <path>`: Output directory (default: `dist/remote`, or `~/.gemini/antigravity/remote-dist` via `addon-host`)
- `--update-base-url <https-url>`: Emit `@updateURL` / `@downloadURL` headers pointing to an HTTPS release base URL
- `--include-offline-config-bridge`: Force-include desktop `configBridge` addons
- `--include-settings-snapshots`: Pack sanitized initial snapshots for approved trusted `settingsBridge` plugins (off by default)
- `--no-addons`: Emit a 0-addon host-only bundle

### 3. One-Shot LAN QR Mobile Transfer (`--serve-remote`)

```bash
node ./bin/addon-host.js --serve-remote --once
```

- Renders a 0-dep UTF-8 QR code and one-time LAN URL (`http://<LAN-IP>:<port>/<128bit-token>/`) directly in your terminal.
- Serves only the exact tokenized allowlist (`/<token>/`, `/<token>/install`, `.user.js`, `.meta.js`, `.lib.js`) with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.
- Auto-shuts down after TTL (`300s` default) or immediately after the first `.user.js` download with `--once`.

### Build Outputs

- `antigravity-remote.user.js`: **Primary universal artifact** — Userscript for iOS Safari (`Userscripts`), Android Firefox (`Violentmonkey`), and Desktop (`Tampermonkey`/`Violentmonkey`) with `@inject-into content`, `@grant GM_getValue`/`GM_setValue`/`GM_deleteValue`, `@run-at document-idle`.
- `antigravity-remote.meta.js`: Userscript auto-update metadata header file.
- `antigravity-remote-host.lib.js`: 0-addon standalone host library for `@require` modular composition (no auto-boot).
- `extension/manifest.json` + `extension/content-script.js`: **Secondary desktop artifact** — Unpacked MV3 Chrome/Edge extension (`world: "ISOLATED"`).
- `remote-runtime.cjs`: Self-contained browser/Node runtime bundle for testing and embedding.
- `build-manifest.json`: Deterministic SHA-256 inventory, `userscript` / `extension` metadata, packed addons, and `rejected` exclusions.

## Running Remote Web Tests

```bash
node --test test/unit/v23-remote-web-adapter.test.js
node --test test/unit/v27-universal-remote-web.test.js
node --test test/unit/v603-self-update-compat-and-bundled-builder.test.js
node --test test/unit/v605-renderer-and-remote-regressions.test.js
node --test test/e2e/v23-remote-web-chromium.test.js
node --test test/e2e/v605-security-and-a11y.test.js
```
