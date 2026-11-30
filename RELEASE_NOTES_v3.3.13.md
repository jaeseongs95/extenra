# Extenra v3.3.13 Release Notes

## Highlights — Comprehensive Security Hardening (`SEC-01` .. `SEC-09`)
- **Desktop Host Admin UI & Secret Isolation (`SEC-01` — CRITICAL)**
  - Switched Desktop Host Settings UI (`src/runtime/renderer/host-settings-ui.js`) to `attachShadow({ mode: 'closed' })` and enforced `ev.isTrusted === true` on all interactive controls.
  - Removed plaintext `token` and `pairingCode` from all renderer IPC snapshots (`getState`, `configureRemoteBridge`, `rotateRemoteBridgeToken` use `includeSecrets: false` and expose `hasPairingCode: boolean` only).
  - Moved pairing-code copy to a dedicated Main-only IPC channel (`addon-host:v3:host-admin-copy-remote-pairing-code`) backed by `electron.clipboard.writeText`.
- **Remote Web Global Isolation, Sealed Registration & `GM_*` Masking (`SEC-02` — CRITICAL)**
  - Removed `window[__remoteAddonHost_*]` global controller exposure (tracked strictly in a private `WeakMap`; duplicate boot returns `controller: null`).
  - Sealed `registerAddon()` with `sanitizeExternalAddonDescriptor` forcing `trustLevel: 'restricted'` and stripping privileged capabilities (`configBridge`, `settingsBridge`, `secrets`, `localLoopback`, `documentTransform`).
  - Captured `GM_*`/`GM` in a private closure at bundle entry (`scripts/build-remote.js`, `scripts/build-hub.js`), masked all 14 `GM_*`/`unsafeWindow` globals on `globalThis`/`window`, shadowed them as `undefined` parameters for packed addons, and narrowed `root.__addonHostRemoteRuntime` to a frozen minimal facade.
- **MV3 `chrome.storage.local` Isolation & Zero `window.localStorage` Token Persistence (`SEC-03` — HIGH)**
  - Declared `permissions: ['storage']` in MV3 `manifest.json`, added `chrome.storage.local` persistence in `remote-host-transport.js` and `remote-host-bridge.js`, and completely removed `window.localStorage` fallback for Bearer tokens and `user-allowed-https-hosts` policies.
- **`@extenra/sdk` CLI Path Containment Jail & AST Sink Scanner (`SEC-04` — HIGH, `SEC-09` — LOW)**
  - Added zero-dependency relative path containment & symlink rejection (`resolveContainedRelativePath`) across manifest, entry scripts, and output paths in `packages/sdk/bin/ag-addon.js`.
  - Upgraded unsafe-sink scanning from regex-only to ESTree AST (`acorn`) + pure static lexical/delimiter-balance fallback scanner (zero dynamic code compilation).
- **Redirect Hardening, Workflow Supply-Chain Pinning, Host-Owned Approvals, Event Bus & Constant-Time LAN Auth (`SEC-05` .. `SEC-09`)**
  - Enforced `redirect: 'manual'` per-hop validation (`MAX_HTTPS_REDIRECTS = 3`) and cross-origin sensitive header stripping in standalone Remote Web `GM_xmlhttpRequest` (`SEC-05`).
  - Eliminated shell injection in `packages/sdk/templates/addon-release.yml` via `env: ADDON_DIR`, added `permissions: { contents: read }`, pinned `@extenra/sdk@3.3.13`, and pinned all GitHub Actions to 40-char commit SHAs across all workflows (`SEC-06`).
  - Removed `settingsBridge` dynamic network self-approval in `init-main.js` and moved dynamic plugin HTTPS/loopback approvals to host-owned `host-preferences.json` (`SEC-07`).
  - Reserved `host:*` event-bus topics strictly for `__host__` (`ERR_RESERVED_HOST_EVENT_TOPIC`) (`SEC-08`).
  - Upgraded `remote-lan-server.js` token comparison to `crypto.timingSafeEqual` (`SEC-09`).

## Verification Results
- Dedicated security regression suite `test/unit/v3313-security-audit-i0018.test.js` (`TC-SEC-01`..`TC-SEC-09`, **8/8 PASS**).
- Full local & 2-OS CI (`ubuntu-latest`, `windows-latest`) `npm run test:all` (**287 pass / 0 fail / 1 skip**, **4/4 Remote E2E**, **Isolated Zero-`node_modules` E2E PASS**).
- Official SonarQube (zero exclusions/suppressions): **Quality Gate `OK`** · `A/A/A/A` · `0` Open Issues · `0` Warnings · **Overall Coverage `96.6%`** · **New Coverage `87.0%`** · **New Duplication `0.67%`**.
