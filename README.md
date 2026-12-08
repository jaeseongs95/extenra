# Extenra

**English** | [한국어](README.ko.md)

Vendor-independent, API-first addon host framework for native Electron desktop apps and cross-device Remote Web browsers.

[![CI](https://github.com/jaeseongs95/extenra/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jaeseongs95/extenra/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/jaeseongs95/extenra)](https://github.com/jaeseongs95/extenra/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Extenra lets a single `AddonManifest.v3` plugin run safely inside a content-addressed staged runtime on Desktop and as isolated userscripts or MV3 extensions across desktop and mobile browsers—surviving native app updates without breaking host bundles.

```mermaid
flowchart LR
  Plugin["AddonManifest.v3 Plugin"] --> Desktop["Desktop Staged Runtime (World 998)"]
  Plugin --> Remote["Remote Web Host (Userscript / MV3)"]
  Desktop --> Kernel["Shared Renderer Kernel & AddonContextV3"]
  Remote --> Kernel
  Remote -. "Optional Paired HTTPS Bridge" .-> Desktop
```

## Features

- **Update-Surviving Desktop Runtime**: Stages a zero-dependency runtime under content-addressed `runtime/<buildSha8>/` directories with a thin loader shim (`< 4 KB`), exact-size ASAR bootstrap patching, and automatic `--reconcile` recovery after host app updates.
- **Universal Cross-Device Remote Web Host**: Delivers addons via public HTTPS `@require` modular userscripts, portable single-file userscripts, LAN QR transfers (`--serve-remote`), and isolated MV3 extensions (`world: "ISOLATED"`), with slotted closed-Shadow-DOM multi-sandbox drawer coexistence.
- **API-First 3-Tier UI (`AddonManifest.v3`)**: Exposes declarative status bar/panel/toolbar slots (Tier 1), host-rendered declarative modals and settings forms (Tier 2), and guarded Shadow DOM surfaces (Tier 3) exclusively on the unified `AddonManifest.v3` contract.
- **Defense-in-Depth Trust Boundaries**: Combines explicit `trusted` / `restricted` tiers, default-deny SHA-256 trust pinning, isolated renderer worlds (`World 998`), closed Shadow DOM isolation, and dual-key SSRF-hardened `net.fetch`.
- **Optional Remote Host Bridge**: Pairs Remote Web clients with your local Desktop Native Host over a self-hosted HTTPS endpoint using a 256-bit CSPRNG bearer token so `settingsBridge`, `configBridge`, and approved loopback calls work seamlessly across devices.
- **First-Class Plugin SDK (`@extenra/sdk`)**: Includes `ag-addon` (`extenra-addon`) CLI scaffolding (`init`, `check`, `pack`, `dev`) and a zero-Electron unit test harness.

## Prerequisites

- **Node.js** `>= 24.0.0` and `npm`
- **Desktop target**: Supported Electron desktop host (e.g., Antigravity Desktop) on Windows, macOS, or Linux
- **Remote Web target (optional)**: Any desktop or mobile browser with a userscript manager (Violentmonkey, Tampermonkey, Safari Userscripts) or Chromium MV3 unpacked extensions

## Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/jaeseongs95/extenra.git
cd extenra
npm ci
```

## Quickstart

### 1. Verify the CLI and check host diagnostics

```bash
node ./bin/addon-host.js --version
node ./bin/addon-host.js --doctor
```

Expected output from `--doctor` (abbreviated):

```json
{
  "ok": true,
  "healthy": true,
  "installedBuildSha8": "9d35913a"
}
```

### 2. Install or upgrade the Desktop Native Host

```bash
node ./bin/addon-host.js --install
```

For subsequent Extenra upgrades without re-patching `app.asar`:

```bash
node ./bin/addon-host.js --upgrade
```

### 3. Scaffold and validate your first `AddonManifest.v3` plugin

```bash
node ./packages/sdk/bin/ag-addon.js init ./my-first-addon my-first-addon
node ./packages/sdk/bin/ag-addon.js check ./my-first-addon
```

To build a deterministic host-only Remote Web verification bundle:

```bash
npm run check:remote
```

## Configuration

Extenra stores host state, trust approvals, and staged runtimes outside the host application bundle (for example under `~/.gemini/antigravity/` on the default profile).

| Topic | Authoritative Reference |
| --- | --- |
| Host CLI flags (`--install`, `--upgrade`, `--reconcile`, `--doctor`, `trust ...`, `--build-remote`) | [CLI and Configuration Reference](docs/cli-reference.md) |
| Host data files (`trust-policy.json`, `remote-bridge.json`, `addon-host-loader.js`) | [CLI and Configuration Reference](docs/cli-reference.md#host-data-files) |
| Plugin manifest schema (`AddonManifest.v3`) & `AddonContextV3` APIs | [AddonManifest.v3 API Reference](docs/API_V3.md) |
| Remote Web userscript & Remote Host Bridge setup | [Remote Web Delivery Guide](docs/REMOTE_WEB.md) |

## Security Model

Extenra enforces strict separation between untrusted UI extensions and privileged host capabilities:

- **Explicit trust tiers**: `restricted` addons run with zero approval for standard UI slots and declared HTTPS origins; `trusted` capabilities (`mainHook`, `settingsBridge`, `configBridge`, `document-transform`, `localLoopback`) require explicit SHA-256 approval in `trust-policy.json` (default-deny).
- **World & DOM isolation**: Desktop renderer scripts execute in Isolated World `998` with zero Page World `0` bridge exposure; built-in Addon Manager and Remote Web drawers use closed Shadow DOM roots and fail-closed CSS sanitization.
- **No `localStorage` secret fallback**: Remote Web bridge credentials stay in isolated extension/userscript storage (`GM_*` or `chrome.storage.local`) or ephemeral memory.

Read the full [Security Model & Trust Boundaries](docs/security-model.md) for deployment guidance, or see [SECURITY.md](SECURITY.md) to report a security vulnerability privately.

## Documentation

Browse the full [Documentation Index](docs/guide.md) organized by task:

| Document | Category | Description |
| --- | --- | --- |
| [Getting Started](docs/getting-started.md) | Tutorial | End-to-end walkthrough from host diagnostics to your first v3 plugin |
| [Installation and Operations](docs/installation-and-operations.md) | How-to | Install, upgrade, update reconciliation, trust management, bridge pairing, and rollback |
| [Remote Web Delivery Guide](docs/REMOTE_WEB.md) | How-to | Public HTTPS `@require` userscripts, MV3 extension, LAN QR transfer, and Remote Host Bridge |
| [CLI and Configuration Reference](docs/cli-reference.md) | Reference | Authoritative flags, files, SDK CLI commands, and error codes |
| [AddonManifest.v3 API Reference](docs/API_V3.md) | Reference | 3-Tier UI APIs, capability-gated namespaces, and `@extenra/sdk` harness |
| [Architecture Overview](docs/ARCHITECTURE.md) | Explanation | Hexagonal ports-and-adapters layout, staged runtime, and design trade-offs |
| [Security Model & Trust Boundaries](docs/security-model.md) | Explanation | Isolation layers, trust pinning, network egress controls, and safe deployment |
| [Security Policy](SECURITY.md) | Policy | Supported versions and private vulnerability reporting |
| [Release Notes Archive](docs/releases/README.md) | Reference | Versioned bilingual release history archived under `docs/releases/` |
| [Releases](https://github.com/jaeseongs95/extenra/releases) | Downloads | Published release archives, checksums, and GitHub release pages |

## Development

Build runtime bundles and run the full verification suite (architecture boundaries, deterministic builds, unit tests, and Chromium/Electron E2E):

```bash
npm run build:runtime
npm run build:remote
npm run test:all
```

## License

Licensed under the [MIT License](LICENSE).
