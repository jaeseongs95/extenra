# Documentation Index

[한국어](guide.ko.md) · [README](../README.md)

This index organizes Extenra documentation by task intent using the Diátaxis framework so you can jump directly to tutorials, operational guides, technical references, or architecture explanations.

## Tutorials (Learn by doing)

- [Getting Started](getting-started.md) — Install Extenra, verify host diagnostics, and scaffold your first `AddonManifest.v3` plugin with `@extenra/sdk`.

## How-to Guides (Solve a specific task)

- [Installation and Operations](installation-and-operations.md) — Install, upgrade, reconcile after native app updates, manage SHA-256 trust approvals, pair the Remote Host Bridge, and roll back cleanly.
- [Remote Web Delivery Guide](REMOTE_WEB.md) — Build and deploy universal Remote Web userscripts, modular `@require` addons, MV3 extensions, and LAN QR transfers across desktop and mobile browsers.

## Reference (Exact technical specifications)

- [CLI and Configuration Reference](cli-reference.md) — Authoritative command flags, update & trusted-source commands, configuration files, environment directories, and error codes for `extenra` (`addon-host`) and `@extenra/sdk` (`extenra-addon`).
- [AddonManifest.v3 & `AddonContextV3` API Reference](API_V3.md) — 3-Tier UI APIs, `ctx.updates`, capability-gated namespaces (`net.fetch`, `configBridge`, `dom`), and `@extenra/sdk` harness reference.
- [AddonManifest.v1 Legacy Contract](SPEC_ADDON_MANIFEST_V1.md) — Frozen v1.x compatibility contract preserved by the v3 runtime adapter.
- [Test Cases](TEST_CASES.md) — Core verification matrix covering contracts, runtime isolation, and browser/Electron end-to-end flows.
- [Release Notes Archive](releases/README.md) — Versioned bilingual release history, upgrade notes, and compatibility summaries.

## Explanation & Architecture (Understand why)

- [Architecture Overview](ARCHITECTURE.md) — Hexagonal ports-and-adapters layout, staged runtime lifecycle, Electron and Remote Web adapters, and design trade-offs.
- [Security Model & Trust Boundaries](security-model.md) — Process isolation, closed Shadow DOM boundaries, default-deny SHA-256 trust pinning, network egress controls, and safe deployment guidelines.
- [Security Policy](../SECURITY.md) — Supported versions and private vulnerability reporting procedures.
