# Security Model & Trust Boundaries

**English** | [한국어](security-model.ko.md) · [Documentation Index](guide.md)

This document explains Extenra's security architecture, isolation boundaries, and safe operational practices. To report a security vulnerability privately, see [SECURITY.md](../SECURITY.md).

## Trust Tiers

Extenra classifies every addon into one of two explicit trust levels:

- **`restricted` (default)**: Runs exclusively in the isolated renderer context with Tier 1/2/3 UI APIs, plugin-scoped storage, sanitized events/services, and allowlisted public HTTPS `net.fetch` (when declared). Cannot access `mainHook`, `settingsBridge`, `configBridge`, `document-transform`, global styles, or `localLoopback`.
- **`trusted`**: May request privileged host capabilities (`settingsBridge`, `configBridge`, `mainHook`, `document-transform`, `localLoopback`), subject to explicit host administrator SHA-256 approval in `trust-policy.json` (`strictTrustPolicy: true` default-deny).

## Trust Boundaries

### 1. Process and World Isolation
- **Desktop**: The preload bridge registers strictly on `session.defaultSession` and exposes zero bindings to Page World `0`. Addon renderer code executes inside Isolated World `998` via a two-phase staged-handle protocol so internal host tokens never appear in plugin scopes.
- **Main Process Confinement**: Privileged file access, configuration writes, loopback RPCs, and clipboard operations for pairing credentials execute exclusively inside the Electron Main Process. `mainHook` modules receive frozen least-privilege brokers and have restricted `require()` access (this serves as a confinement and TOCTOU guard, not an OS process sandbox).
- **Remote Web**: Runtime bundles execute in isolated content/extension worlds, seal the public bootstrap interface to single execution without exposing privileged controller handles, isolate privileged userscript APIs from addon scopes, and default dynamically registered external addons to `restricted`.

### 2. UI and Administrative Control Isolation
- **Desktop Addon Manager**: Renders inside a closed Shadow DOM, validates genuine user interaction on administrative controls, strips plaintext bridge secrets from renderer state snapshots, and performs pairing-code clipboard copy exclusively in the Main Process.
- **Remote Host Drawer**: Defaults to closed Shadow DOM across userscript and MV3 extension builds so page scripts cannot inspect bridge pairing inputs, while preserving unified multi-addon display through slotted light-DOM projections for non-sensitive cards.
- **Addon UI & CSS**: Addon slots mount inside isolated Shadow DOM containers by default (`AddonManifest.v3`) with escape-decoded CSS sanitization, strict `@`-rule allowlisting, and non-removable attribution badges on Tier-2 overlays.

### 3. Integrity and Supply-Chain Guarantees
- **Default-Deny SHA-256 Pinning**: Trusted plugins require exact SHA-256 digest matching against `trust-policy.json` before execution; modifying a trusted plugin bundle invalidates execution until re-approved via `extenra trust approve <pluginId>`.
- **Packaging Path Containment**: `@extenra/sdk` enforces relative POSIX path containment, rejects symbolic links (including dangling links), and performs AST-based static script safety checks before packing.
- **Atomic Host Writes**: Configuration, trust policy, and backup files are written atomically under exclusive file locks with reserved host filenames protected from plugin bridge access.

### 4. Storage and Credential Isolation
- **MV3 Browser Extension**: Stores Remote Host Bridge connection credentials and allowlists in isolated `chrome.storage.local` rather than page-shared browser storage, falling back to ephemeral in-memory storage when isolated storage is unavailable.
- **Remote Host Bridge**: Disabled by default, bound to `127.0.0.1`, authenticated with a 256-bit CSPRNG Bearer token stored in reserved `remote-bridge.json`, and guarded by strict `Origin` CORS allowlisting.

### 5. Network Egress, Diagnostics, and Host Config Boundaries
- **Public HTTPS (`permissions.net.httpsHosts`) & Updaters**: Applies a strict pre-parse URL syntax gate, restricts targets to public FQDNs, omits browser credentials, validates every manual redirect hop (maximum 3 hops) while stripping sensitive headers across origins, and pre-resolves DNS on Desktop (including GitHub release installers and host/plugin updaters) to block private/loopback/link-local/IMDS and IPv4-embedded IPv6 ranges with pinned IP + TLS SNI connections.
- **Local Loopback (`permissions.net.localLoopback`)**: Restricted to `trusted` plugins with explicit port allowlists, normalized to `127.0.0.1`, zero redirects, and host-owned dynamic approvals stored in reserved `host-preferences.json`.
- **Structured Fail-Closed Diagnostics**: Host IPC and Remote Host Bridge error boundaries return closed allowlisted diagnostic codes and safe summaries without echoing raw internal exception text or unredacted upstream error strings.
- **Declarative Config & Settings Bridges (`ctx.configBridge`, `ctx.settingsBridge`)**: Enforces named-scope path confinement, no-follow regular-file and hardlink guards, CAS concurrency checks, backup rotation, desktop-only raw corrupt recovery (never exposed over Remote Host Bridge), default-deny plaintext secret rejection (`settingsBridge.rejectSecrets` defaults to `true`), and per-action read/write permission intersection.

## Safe Deployment Guidelines

1. **Keep Remote Host Bridge on loopback**: Bind to `127.0.0.1` and terminate TLS externally (for example, Caddy, Cloudflare Tunnel, or Tailscale Funnel) whenever accessing from mobile or external devices. Never expose plain HTTP on public networks.
2. **Pin remote host libraries with SHA-256**: When authoring modular `@require` userscripts, pin a specific versioned release URL with `#sha256=<digest>` rather than an unpinned floating URL.
3. **Review trusted bundles before approval**: Inspect plugin source and digests before running `extenra trust approve <pluginId>`.
4. **Stay on supported releases**: Upgrade promptly when security hardening releases are published. See [SECURITY.md](../SECURITY.md) for supported version lines.
