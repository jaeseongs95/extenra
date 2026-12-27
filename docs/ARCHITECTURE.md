# Architecture Overview

**English** | [한국어](ARCHITECTURE.ko.md) · [Documentation Index](guide.md)

Extenra uses a hexagonal (Ports & Adapters) architecture to keep vendor-neutral addon policy strictly decoupled from desktop Electron/ASAR packaging, browser delivery, and host-specific profiles.

## Context

Desktop applications often overwrite bundled resources during automatic updates, while users increasingly work across both desktop apps and mobile/remote browsers. Extenra solves this by introducing a single vendor-neutral modular addon runtime (`AddonManifest.v4`) that runs inside a content-addressed staged runtime on Desktop and as isolated userscripts or MV3 extensions on Remote Web.

## Component Overview

```mermaid
flowchart LR
  CLI["Host CLI (src/cli)"] --> Core["Core Policy (src/core)"]
  CLI --> ElectronAdapter["Electron Adapter (src/adapters/electron)"]
  CLI --> RemoteAdapter["Remote Web Adapter (src/adapters/remote-web)"]
  Profiles["Host Profiles (src/profiles)"] --> CLI
  ElectronAdapter --> StagedRuntime["Staged Runtime (dist/runtime)"]
  StagedRuntime --> MainRuntime["Main Process Services & Brokers"]
  StagedRuntime --> Preload["Sandboxed Preload (World 998)"]
  Preload --> Kernel["Renderer Kernel & AddonContextV3"]
  RemoteAdapter --> RemoteBundle["Userscript / Host Lib / MV3 Bundle"]
  RemoteBundle --> Kernel
  RemoteBundle -. "Optional Paired HTTPS Bridge" .-> MainRuntime
```

## Layer Responsibilities

### 1. Core Policy (`src/core/`)
- **Vendor- and runtime-neutral**: Zero Electron, ASAR, Antigravity, or direct Node.js `fs`/`path` imports (`FileSystemPort` dependency injection).
- **Manifest Validation & Normalization**: Pure zero-dependency JSON Schema Draft-07 validator (`json-schema-validator.js`) validating `AddonManifest.v4` modular bundle schemas, SemVer 2.0.0 compatibility, explicit `trustLevel` (`trusted` \| `restricted`), and realpath confinement.
- **Policies & Coordination**: Default-deny SHA-256 trust evaluator (`trust-policy-port.js`), exclusive slot/namespace collision detector (`slot-registry.js`), network egress rules (`net-policy.js`), Tier-2 UI schema validation (`ui-schema-validator.js`), service ACL sanitization (`service-bus-policy.js`), and deterministic `loadOrder` lifecycle planning (`lifecycle-coordinator.js`).

### 2. Host-Agnostic CLI (`src/cli/`)
- `main.js` composes segregated ports (`HostLifecyclePort`, `AddonStorePort`, `TrustPolicyPort`) through `createCliApp(...)`.
- Resolves an opaque host context once per invocation without coupling to Electron, ASAR internals, or concrete host profiles.

### 3. Electron Desktop Adapter (`src/adapters/electron/`)
- Implements desktop lifecycle, transactional runtime staging (`runtime/<buildSha8>/`), thin loader shim generation (`addon-host-loader.js`, budgeted `< 4096 B`), exact-size ASAR bootstrap patching (`asar-patcher.js`), backup retention (`backups/`), and auto-update survival (`update-reconciler.js`).
- Preserves intentional rollbacks and verifies original build hashes before modifying host bundles.

### 4. Zero-Dependency Staged Runtime (`src/runtime/` -> `dist/runtime/`)
- **Main Process (`src/runtime/main/`)**: Pre-ready preload registration on `session.defaultSession`, single-claim frame/origin/nonce verification, `PortalArbiter`, `TrustVerifier`, `mainHook` frozen brokers (blocking `require()` of `fs`, `electron`, `node_modules`, absolute paths, `file://`, and `.mjs` as a confinement and TOCTOU guard — not an OS process sandbox), `settingsBridge`, `configBridge` (including `postWriteRpc` refresh and declarative `scopeActions`), `netFetchBroker` (DNS pre-resolution + pinned IP/SNI), `hostAdminService`, and optional `remoteBridgeServer`.
- **Preload (`src/runtime/preload/`)**: Single-file sandboxed preload (`preload-bridge.cjs`) bridging IPC exclusively to Isolated World `998` with zero Page World `0` exposure.
- **Renderer Kernel (`src/runtime/renderer/`)**: Single-file bundled kernel (`kernel-bundle.cjs`) providing `AddonContextV3`, Shadow DOM slot isolation, CSS scoping and sanitization, Tier 1/2/3 UI managers, sanitized event and service buses, and the built-in closed Shadow DOM Addon Manager UI.

### 5. Remote Web Adapter (`src/adapters/remote-web/` & `scripts/build-remote.js`)
- Reuses the shared renderer kernel (`kernel.js`) and `HostBridgePort` contract inside browsers via public HTTPS `@require` modular userscripts, standalone single-file userscripts, and MV3 extensions (`world: "ISOLATED"`).
- Provides strict origin allowlisting, scoped Trusted Types enforcement, zero-HTML-sink DOM helpers, isolated extension/userscript storage, slotted closed-Shadow-DOM multi-sandbox drawer coexistence, and optional pairing to the Desktop Remote Host Bridge.

### 6. Host Profiles (`src/profiles/`)
- All application-specific paths, allowed origins, UI anchors, and declarative config scopes live strictly in profile modules (`antigravity.js`, `antigravity-remote-web.js`). Another host can integrate by supplying its own profile and ports without modifying `src/core/` or `src/cli/`.

## Design Trade-offs

- **Zero runtime `node_modules` in `dist/runtime/`**: Keeps desktop startup fast, deterministic, and immune to host Node/Electron dependency conflicts, at the cost of maintaining lightweight zero-dependency implementations (such as the pure Draft-07 JSON Schema validator and static bundlers).
- **Content-addressed staging (`runtime/<buildSha8>/`) + thin shim**: Avoids re-patching `app.asar` on routine Extenra upgrades (`--upgrade` only stages new runtime files and updates `addon-host-loader.js`), keeping host bundle mutations minimal.
- **Explicit `trusted` vs `restricted` split**: Enables zero-approval onboarding for pure UI addons (`restricted`) while requiring explicit SHA-256 trust pinning for filesystem, loopback, or document-transform capabilities (`trusted`).

## Related Documentation

- [Security Model & Trust Boundaries](security-model.md)
- [AddonManifest.v4 & `AddonContextV3` API Reference](API_V3.md)
- [ADR-0002: Multi-File Modular Renderer Addons](architecture/decisions/0002-multi-file-modular-renderer-addons.md)
- [ADR-0003: Runtime Boundary and Governance Exceptions](architecture/decisions/0003-runtime-boundary-and-governance-exceptions.md)
- [Remote Web Delivery Guide](REMOTE_WEB.md)
