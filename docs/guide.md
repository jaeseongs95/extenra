# Documentation Index

**English** | [한국어](guide.ko.md) · [README](../README.md)

This index organizes Extenra documentation by task intent using the Diátaxis framework so you can jump directly to tutorials, operational guides, technical references, or architecture explanations.

## Tutorials (Learn by doing)

- [Getting Started](getting-started.md) — Install Extenra, verify host diagnostics, and scaffold your first modular `AddonManifest.v4` plugin with `@extenra/sdk`.

## How-to Guides (Solve a specific task)

- [Installation and Operations](installation-and-operations.md) — Install, upgrade, reconcile after native app updates, manage SHA-256 trust approvals, pair the Remote Host Bridge, and roll back cleanly.
- [Remote Web Delivery Guide](REMOTE_WEB.md) — Build and deploy universal Remote Web userscripts, modular `@require` addons, MV3 extensions, and LAN QR transfers across desktop and mobile browsers.

## Reference (Exact technical specifications)

- [CLI and Configuration Reference](cli-reference.md) — Authoritative command flags, update & trusted-source commands, configuration files, environment directories, and error codes for `extenra` (`addon-host`) and `@extenra/sdk` (`extenra-addon`).
- [AddonManifest.v4 & `AddonContextV3` API Reference](API_V3.md) — Modular bundle contract, 3-Tier UI APIs, `ctx.updates`, capability-gated namespaces (`net.fetch`, `configBridge`, `dom`), and `@extenra/sdk` harness reference.
- [Static Analyzer Policy v1](analyzer-policy.md) — Versioned `AnalyzerPolicyV1` rule catalog, MIME allowlist, CLI flags, and structured `diagnostics[]` format.
- [Test Cases](TEST_CASES.md) — Core verification matrix covering contracts, runtime isolation, and browser/Electron end-to-end flows.
- [Release Notes Archive](releases/README.md) — Versioned bilingual release history, upgrade notes, and compatibility summaries.

## Explanation & Architecture (Understand why)

- [Architecture Overview](ARCHITECTURE.md) — Hexagonal ports-and-adapters layout, staged runtime lifecycle, Electron and Remote Web adapters, and design trade-offs.
- [ADR-0002: Multi-File Modular Renderer Addons](architecture/decisions/0002-multi-file-modular-renderer-addons.md) — Architecture decision record for `v6.0.0` `AddonManifest.v4` multi-file renderer bundles.
- [ADR-0003: Runtime Boundary and Governance Exceptions](architecture/decisions/0003-runtime-boundary-and-governance-exceptions.md) — Policy record for zero `node:vm` execution, bounded `createRequire` loading, OS profile isolation, Git history preservation, and independent release gating.
- [ADR-0004: Full Interface Contract Architecture](architecture/decisions/0004-full-interface-contract-v610.md) — Three-layer runtime, `TestHarnessV1`, and `AnalyzerPolicyV1` contracts, static test host loading, and closed Tier-2 overlay encapsulation.
- [Security Model & Trust Boundaries](security-model.md) — Process isolation, closed Shadow DOM boundaries, default-deny SHA-256 trust pinning, network egress controls, and safe deployment guidelines.
- [Security Policy](../SECURITY.md) — Supported versions and private vulnerability reporting procedures.
