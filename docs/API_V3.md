# AddonManifest.v3 & `AddonContextV3` API Reference

[한국어](API_V3.ko.md) · [Documentation Index](guide.md)

Extenra provides an **API-First, 3-Tier Progressive Abstraction** (`AddonManifest.v3` + `AddonContextV3`) with strict capability gating while preserving backward compatibility across `v3.x` for `AddonManifest.v1` and `AddonManifest.v2` plugins via `createV2CompatAdapter(v3)`.

## 1. 3-Tier Host UI Architecture

| Tier | Ownership | APIs | Recommended Use |
| --- | --- | --- | --- |
| **Tier 1 (Zero-DOM Semantic)** | Host 100% | `ui.showToast`, `ui.confirm`, `ui.prompt`, `ui.registerCommand`, `ui.registerStatusItem`, `ui.registerSettingsPage` | Default for notifications, confirmations, status bar items, and settings pages across Desktop and Remote Web |
| **Tier 2 (Host-Positioned Overlays + Declarative JSON Schema)** | Host owns geometry, viewport flip/shift, mobile bottom-sheet, Top Layer, and `Addon: <displayName>` badge | `ui.openPopup`, `ui.openModal`, `ui.openPanel` (`PlacementSpec`, 16 closed primitives, static `visibleWhen` / `disabledWhen`, `handle.update(nextTree)`) | Popups, quick-settings panels, forms, and interactive drawers without manual DOM positioning |
| **Tier 3 (Controlled Escape Hatch)** | Host owns Shadow DOM isolation and `--ag-*` tokens; plugin owns inner DOM | `ui.mountCanvas`, `ui.createStyleElementSafe`, `dom.*` (`document-transform` for `trusted` plugins) | Custom canvases or host-document transforms |

## 2. `AddonContextV3` Namespaces

### Always-Available Namespaces

| Namespace | Summary |
| --- | --- |
| `apiVersion` | Constant `3` |
| `meta` | Frozen plugin metadata (`pluginId`, `displayName`, `version`, `trustLevel`) |
| `env` | Active `surface` (`desktop` \| `remote-web`), `layoutMode`, and capability flags (`hostProfileId` is never exposed) |
| `theme` | Host theme mode and `--ag-*` design tokens |
| `i18n` | Host locale state and change subscription |
| `ui` | Tier 1/2/3 UI surfaces governed by `permissions.ui` |
| `storage` | Host-persistent plugin-scoped KV store (`get`, `getAll`, `set`, `setMany`, `delete`, `keys`, `clear`, `getPersistenceMode`, `onDidChange`) backed by `HOST_DATA_DIR/plugin-storage/<pluginId>.json` on Desktop (immune to random-port restarts) and isolated extension/userscript storage on Remote Web |
| `events` | Sanitized cross-plugin pub/sub bus (`host:*` emission reserved exclusively for the host runtime) |
| `services` | Cross-plugin RPC (`<pluginId>.<name>`) with default-deny `allowedCallers` and payload sanitization |
| `lifecycle` | `AbortSignal` and `onDispose(fn)` teardown registration |

### Capability-Gated Namespaces

Each namespace below is `undefined` unless declared in the manifest, permitted by trust policy, and supported on the active surface:

#### `ctx.net.fetch(url, init?)`
- **`permissions.net.httpsHosts`** (Desktop and Remote Web):
  - Public HTTPS FQDNs only (`<= 253` chars; raw IPs, `localhost`, internal suffixes, and forbidden authentication origins are blocked).
  - Enforces `credentials: 'omit'`, manual redirect validation (maximum 3 hops with per-hop allowlist checks and cross-origin sensitive header removal), and Desktop Main-process DNS pre-resolution rejecting private/loopback/link-local/IMDS addresses with pinned IP + TLS SNI connections.
- **`permissions.net.localLoopback`** (Desktop `trusted` only, or Remote Web via authenticated Desktop Remote Host Bridge):
  - Explicit integer ports `1024..65535` or profile-resolved named targets, normalized to `127.0.0.1` with zero redirects.

#### `ctx.configBridge`
Available to `trusted` plugins declaring `permissions.configBridge.scopes` (Desktop IPC or authenticated Remote Host Bridge):

| Method | Access | Behavior |
| --- | :---: | --- |
| `read(scopeId)` | `ro` \| `rw` | Read the named host configuration scope with CAS `sha256` metadata |
| `write(scopeId, data, opts?)` | `rw` | Atomically write JSON with CAS concurrency protection, backup rotation, and optional `postWriteRpc` host refresh (`hostRefreshed`, `hostRefreshReason`) |
| `refresh(scopeId)` | `ro` \| `rw` | Trigger a manual or retry host refresh RPC on a `postWriteRpc`-enabled scope |
| `invokeAction(scopeId, actionId, payload?)` | Per-action `ro` \| `rw` | Invoke a profile-declared Main-Process scope action (for example, `get-states`, `start-oauth`, `complete-oauth`, `disconnect-oauth` on `antigravity:mcp-config`) with strict permission intersection and redacted state projections |

#### `ctx.settingsBridge`
Available to `trusted` plugins declaring `settingsBridge`: provides deep-frozen settings snapshots and atomic host-file persistence (`get()` / `getSettings()` / `getSnapshot()`, `onChange(cb)` / `onSettingsChange(cb)` / `onDidChange(cb)`, and `save(data)` / `saveSettings(data)`).

#### `ctx.dom`
Manifest-gated DOM helpers (`observeRegion`, `isElementInsideIgnored`, `mountSlot`, `unmountSlot`).

## 3. Developer SDK (`@extenra/sdk`)

Located in `packages/sdk/` as a separate `devDependency` so the Extenra runtime keeps zero added runtime dependencies:

- Full TypeScript definitions (`packages/sdk/index.d.ts`)
- `defineAddon()` and `h()` declarative UI tree builder
- `createTestHost({ surface: 'desktop' | 'remote-web', remoteBridgeConnected?, onConfigScopeRefresh?, onConfigScopeAction? })` parity test harness
- `extenra-addon` / `ag-addon` CLI (`init`, `check`, `dev`, `build`, `pack`) — see [CLI and Configuration Reference](cli-reference.md)
- Reusable GitHub Actions workflow template (`packages/sdk/templates/addon-release.yml`)
