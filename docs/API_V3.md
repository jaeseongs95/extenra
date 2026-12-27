# AddonManifest.v4 & `AddonContextV3` API Reference

**English** | [한국어](API_V3.ko.md) · [Documentation Index](guide.md)

Extenra provides an **API-First, 3-Tier Progressive Abstraction** (`AddonManifest.v4` + `AddonContextV3`) with strict capability gating on the unified `schemaVersion: 4` modular bundle contract.

## 0. `AddonManifest.v4` Modular Bundle Contract

Starting in `v6.0.0`, every renderer addon declares a multi-file CommonJS/JSON bundle directory under `entry.rendererBundle`:

```json
{
  "schemaVersion": 4,
  "apiVersion": 3,
  "pluginId": "example-addon",
  "displayName": "Example Addon",
  "version": "1.0.0",
  "capabilities": ["renderer"],
  "entry": {
    "rendererBundle": {
      "rootDir": "src",
      "entryFile": "index.js",
      "format": "cjs"
    }
  },
  "integrity": {
    "rendererBundleSha256": "<64-hex-merkle-digest>"
  }
}
```

- Relative `require('./helper')` and `require('./data.json')` calls resolve strictly inside `rootDir`; JSON modules are deeply frozen.
- Legacy `schemaVersion: 3`, `entry.rendererScript`, and `integrity.rendererSha256` are rejected fail-closed in `v6.0.0`. See [ADR-0002](architecture/decisions/0002-multi-file-modular-renderer-addons.md).

## 1. 3-Tier Host UI Architecture

| Tier | Ownership | APIs | Recommended Use |
| --- | --- | --- | --- |
| **Tier 1 (Zero-DOM Semantic)** | Host 100% | `ui.showToast`, `ui.confirm` (`details`, `codeBlock`, `variant`), `ui.prompt`, `ui.registerCommand` (`getLabel`, `shortcut`, `update()`), `ui.registerStatusItem` & `ui.registerSectionAction` (`surfaces`, `getLabel`, `hasSectionTarget`), `ui.registerSettingsPage` (`inline-settings`), `ui.openHostBridgeDialog` | Default for notifications, confirmations, status bar items, section actions, and settings pages across Desktop and Remote Web |
| **Tier 2 (Host-Positioned Overlays + Declarative JSON Schema)** | Host owns geometry, viewport flip/shift, mobile bottom-sheet, Top Layer, `handle.surfaceMode`, and `Addon: <displayName>` badge | `ui.openPopup`, `ui.openModal`, `ui.openPanel` (`PlacementSpec` with `anchorRect`, 18 closed primitives including `tabs`, `tooltip`/`error`/`inputMode`, rich `list` `subtitle`/`badges`/`actions[]`, static `visibleWhen` / `disabledWhen`, no-op guarded `handle.update(nextTree)`) | Popups, quick-settings panels, forms, and interactive drawers without manual DOM positioning |
| **Tier 3 (Controlled Escape Hatch)** | Host owns Shadow DOM isolation and `--ag-*` tokens; plugin owns inner DOM | `ui.mountCanvas` (idempotent live token CSS sync), `ui.createStyleElementSafe`, `dom.*` (`document-transform` for `trusted` plugins) | Custom canvases or host-document transforms |

## 2. `AddonContextV3` Namespaces

### Always-Available Namespaces

| Namespace | Summary |
| --- | --- |
| `apiVersion` | Constant `3` |
| `meta` | Frozen plugin metadata (`pluginId`, `displayName`, `version`, `trustLevel`) |
| `env` | Active `surface` (`desktop` \| `remote-web`), `hostVersion`, `layoutMode`, capability flags (`hasRemoteHostBridge`, `hasConfigBackups`, `hasStructuredDiagnostics`, etc.; `hostProfileId` is never exposed), `getRemoteBridgeState()`, `onRemoteBridgeChange()`, and `openExternal(url)` (`https:` only, no userinfo) |
| `theme` | Host theme mode, `--ag-*` design tokens (including `--ag-accent-subtle`, `--ag-success-subtle`, `--ag-warning-subtle`, `--ag-danger-subtle`, `--ag-hover-bg`, `--ag-surface-alt`), and `onDidChange` |
| `i18n` | Host locale state, normalized `getLanguage()`, `createTranslator(bundles)`, and change subscription |
| `ui` | Tier 1/2/3 UI surfaces governed by `permissions.ui` (including `ui.openHostBridgeDialog()` and `ui.hasSectionTarget()`) |
| `storage` | Host-persistent plugin-scoped KV store (`get`, `getAll`, `has`, `getQuota`, `compareAndSet`, `set`, `setMany`, `delete`, `keys`, `clear`, `getPersistenceMode`, `onDidChange`) backed by `HOST_DATA_DIR/plugin-storage/<pluginId>.json` on Desktop (immune to random-port restarts) and isolated extension/userscript storage on Remote Web |
| `events` | Sanitized cross-plugin pub/sub bus (`host:*` emission reserved exclusively for the host runtime) |
| `services` | Cross-plugin RPC (`<pluginId>.<name>`) with default-deny `allowedCallers`, `visibility: 'host-only'`, `onDidChange`, `whenReady`, and payload sanitization |
| `lifecycle` | `signal` (`AbortSignal`), `isVisible`, `onVisibilityChange`, `whenDomReady`, managed timers (`setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`), `createDisposableStore`, and `onDispose(fn)` |
| `clipboard` | Capability-checked clipboard write helper (`writeText(text)`) |
| `files` | Clean browser text file export/import helpers (`exportText(opts)`, `importText(opts)`) |
| `security` | Always-available Fail-Closed error normalizer (`sanitizeError(err, opts?)` returning a frozen `SanitizedError`: `{ code, reason, category, httpStatus, retryable, safeSummary }` with `reason === code`) and linear-time best-effort text redaction helper (`redactText(text)`) |
| `updates` | Self-scoped update status & verification API (`getStatus()`, `check()`, `requestUpdate()`, `onStatusChange(cb)`); on Desktop delegates to trusted-source verification & staging, on Remote Web returns `supported: false` (`ERR_UPDATE_DESKTOP_ONLY`) |

### `AddonManifest.v4` Optional Update Metadata
Plugins may optionally declare a top-level `update` object (`{ github: "owner/repo", assetName?: "bundle.tar.gz", checksumAsset?: "SHA256SUMS.txt", channel?: "stable" | "prerelease" }`) in `AddonManifest.v4` so the host can resolve a repository source prior to explicit user binding (subject to `trusted-sources.json`).

### Capability-Gated Namespaces

Each namespace below is `undefined` unless declared in the manifest, permitted by trust policy, and supported on the active surface:

#### `ctx.net` (`canFetch`, `fetch`, `resolvePort`, `allocatePort`, `releasePort`, `listPorts`)
- **`canFetch(url)`**: Synchronous pre-flight check returning `{ allowed, channel, reason, requiresUserApproval }` against the plugin's declared URL policy without invoking the broker.
- **`fetch(url, init?)`**: Supports `init.signal` (`AbortSignal`) for live request cancellation (resolves `{ ok: false, reason: 'ERR_NET_ABORTED', aborted: true }`) and exposes non-enumerable `.text()` / `.json()` response helpers.
- **`resolvePort(target)`**: Resolves the active host-owned loopback lease (`{ ok, pluginId, target, host, port, origin, leaseId, preferredPort, fallbackUsed, allocatedAt, hostPid, reason }`) for a declared named `localLoopback` target on Desktop (or read-only via authenticated Remote Host Bridge on Remote Web).
- **`allocatePort(target, options?)`**: Desktop `trusted`-only port lease allocation (supports `{ forceRotate?: boolean }` to rotate an existing lease to a fresh free `127.0.0.1` port). Returns `ERR_PORT_MUTATION_DESKTOP_ONLY` on Remote Web.
- **`releasePort(target)`**: Desktop `trusted`-only lease release returning `{ ok, pluginId, target, released, reason }`. Returns `ERR_PORT_MUTATION_DESKTOP_ONLY` on Remote Web.
- **`listPorts()`**: Lists all active loopback port leases owned by the calling plugin (`{ ok, ports, reason }`).
- **`permissions.net.httpsHosts`** (Desktop and Remote Web):
  - Public HTTPS FQDNs only (`<= 253` chars; raw IPs, `localhost`, internal suffixes, and forbidden authentication origins are blocked).
  - Enforces `credentials: 'omit'`, manual redirect validation (maximum 3 hops with per-hop allowlist checks and cross-origin sensitive header removal), and Desktop Main-process DNS pre-resolution rejecting private/loopback/link-local/IMDS addresses with pinned IP + TLS SNI connections.
- **`permissions.net.localLoopback`** (Desktop `trusted` only, or Remote Web via authenticated Desktop Remote Host Bridge):
  - Explicit integer ports `1024..65535` or profile-resolved named targets, normalized to `127.0.0.1` with zero redirects.

#### `ctx.secrets`
Available to `trusted` plugins declaring `permissions.secrets`: provides `set`, `has`, `delete`, `keys`, `getPersistenceMode`, `onDidChange(cb)`, and opt-in `get` (only when `allowRead: true`).

#### `ctx.configBridge`
Available to `trusted` plugins declaring `permissions.configBridge.scopes` (Desktop IPC or authenticated Remote Host Bridge), with declarative scope metadata (`displayPath`, `supportsRefresh`, `supportsBackups`, `actions`) and optional sibling `plugin.json` metadata (`item.meta`):

| Method | Access | Behavior |
| --- | :---: | --- |
| `read(scopeId)` | `ro` \| `rw` | Read the named host configuration scope with CAS `sha256` and `displayPath` metadata |
| `write(scopeId, data, opts?)` | `rw` | Atomically write JSON with CAS concurrency protection, backup rotation, and optional `postWriteRpc` host refresh (`hostRefreshed`, `hostRefreshReason`) |
| `refresh(scopeId)` | `ro` \| `rw` | Trigger a manual or retry host refresh RPC on a `postWriteRpc`-enabled scope |
| `invokeAction(scopeId, actionId, payload?)` | Per-action `ro` \| `rw` | Invoke a profile-declared Main-Process scope action (for example, `get-states`, `start-oauth`, `complete-oauth`, `disconnect-oauth`, `refresh-server` on `antigravity:mcp-config`) with strict permission intersection and redacted state projections |
| `listBackups(scopeId)` | `ro` \| `rw` | List rotated backups for the declared configuration scope |
| `restoreBackup(scopeId, opts?)` | `rw` | Restore a named (or latest) backup with CAS `expectedSha256` checking and optional host refresh |

#### `ctx.settingsBridge`
Available to `trusted` plugins declaring `settingsBridge`: provides deep-frozen settings snapshots and atomic host-file persistence (`get()` / `getSettings()` / `getSnapshot()`, `onChange(cb)` / `onSettingsChange(cb)` / `onDidChange(cb)`, and `save(data)` / `saveSettings(data)`). Starting in `v5.0.0`, `settingsBridge.rejectSecrets` defaults to `true` (default-deny), enforcing fail-closed rejection (`ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN`) of plaintext secret keys or credential values across Desktop IPC, Remote Host Bridge, Remote Web local storage, and `@extenra/sdk` test host boundaries unless explicitly opted out with `rejectSecrets: false`.

#### Structured Host Diagnostics (`diagnostic`)
Bridge failures across `ctx.net`, `ctx.secrets`, `ctx.configBridge`, `ctx.settingsBridge`, `ctx.clipboard`, `ctx.files`, `ctx.env.openExternal`, `ctx.ui.openHostBridgeDialog`, and `ctx.updates` attach a deeply frozen `diagnostic` object (`{ code, category, httpStatus, retryable, safeSummary }`, where `category` is one of `'auth' | 'network' | 'timeout' | 'validation' | 'permission' | 'conflict' | 'filesystem' | 'unavailable' | 'rate_limit' | 'internal'`) alongside existing `.reason` / `.hostRefreshReason` fields (and `hostRefreshDiagnostic` when a host refresh RPC fails). For `get-states` scope actions, server failure projections use the canonical `servers[name].diagnostic` object (with `needsAuth`). Check `ctx.env.capabilities.hasStructuredDiagnostics` to detect support.

#### `ctx.dom`
Manifest-gated DOM helpers (`getNoTranslateSelector`, `observeRegion`, `observeMutations` with `pauseWhile`/`takeRecords`/`ignoreHostOwned`, `queryAnchor`, `listAnchors`, `isElementInsideIgnored`, `mountSlot`, `unmountSlot`).

## 3. Developer SDK (`@extenra/sdk`)

Located in `packages/sdk/` as a separate `devDependency` so the Extenra runtime keeps zero added runtime dependencies:

- Full TypeScript definitions (`packages/sdk/index.d.ts`, `browser.d.ts`, `test-host.d.ts`, `test-harness.d.ts`) and entrypoints (`@extenra/sdk`, `@extenra/sdk/browser`, `@extenra/sdk/test-host`, `@extenra/sdk/test-harness`, `@extenra/sdk/cli`)
- `defineAddon()` and `h()` declarative UI tree builder
- Standalone zero-dependency `createTestHost({ surface: 'desktop' | 'remote-web', hostVersion?, remoteBridgeConnected?, uiAnchors?, onOpenHostBridgeDialog?, onClipboardWrite?, onOpenExternal?, onConfigScopeRefresh?, onConfigScopeAction? })` parity test harness implementing `TestHarnessV1` (`testHarnessVersion: 1`, read-only JSON DTO snapshots plus event-pipeline actions `dismissToast`, `triggerToastAction`, `respondDialog`, `triggerOverlayNode`, `closeOverlay`, `getOverlayCanvas`, `getSettingsUiState`, `getMountedArtifactSummary`)
- Dual CJS and browser global UMD harness `packages/sdk/dist/test-harness-browser.js` (`module.exports` and `globalThis.ExtenraTestHarness.createKernelTestHarness(kernel, hostToken)`) exposing the same read-only DTO contract and `getTargetViewportBox(scope)` for Node and real Chromium CDP `Input.dispatch*` tests
- Kernel bundle pairing: `dist/runtime/renderer/kernel-bundle.cjs` includes Desktop Settings UI (`includeHostSettingsUi: true`), whereas `packages/sdk/dist/kernel-bundle.cjs` targets Remote Web (`includeHostSettingsUi: false`)
- Opaque handle contract: Tier-2 declarative schema overlays expose `OverlayHandle.element === null` and `OverlayHandle.bodyEl === null` (inspect and drive them via `TestHarnessV1` DTOs), while Tier-3 trusted canvas overlays expose an opaque host container; do not depend on internal `data-addon-host-*` attributes or Shadow DOM modes in addon tests
- Preferred file export API: use `ctx.files.exportText({ filename, content, mimeType })` with the allowlisted MIME types documented in [Static Analyzer Policy v1](analyzer-policy.md)
- `extenra-addon` / `ag-addon` CLI (`init`, `check`, `dev`, `build`, `pack`, optional `--from-esm <dir>`, `--policy <1>`, `--format <json|text>`) with `--manifest <path>` support and automatic `addon-manifest.v4.json` / `addon-manifest.json` discovery — see [CLI and Configuration Reference](cli-reference.md) and [Static Analyzer Policy v1](analyzer-policy.md)
- Reusable GitHub Actions workflow template (`packages/sdk/templates/addon-release.yml`)
