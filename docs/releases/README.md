# Release Notes Archive

**English** | [한국어](README.ko.md) · [Documentation Index](../guide.md)

This index lists published Extenra release notes in reverse chronological order. Each entry provides bilingual English and Korean release documentation alongside compatibility and checksum references.

| Version | Release Date | Summary |
| --- | --- | --- |
| [v6.1.1](RELEASE_NOTES_v6.1.1.md) | 2026-12-29 | Faster Remote Web bundle rebuilds via manifest-sealed pre-verified host AST hashes and static analyzer optimizations (~66% faster with addons, ~90% faster host-only), fixes for false-positive static truncation blocking multi-file addon rebuilds, explicit static SVG tag allowlist resolution in the Remote Web bootstrapper, and official test metadata adapter alignment |
| [v6.1.0](RELEASE_NOTES_v6.1.0.md) | 2026-12-27 | Full interface contracts (`TestHarnessV1` public closed-Shadow test API & `AnalyzerPolicyV1` versioned `EXA-*` static verification contract), immediate trust-revocation cleanup, defense-in-depth filesystem/renderer/Remote Web isolation, and live Chromium UI/UX & WCAG AA accessibility verification |
| [v6.0.4](RELEASE_NOTES_v6.0.4.md) | 2026-12-16 | In-app host self-update compatibility (`*Port`→`*BaseUrl` loopback HTTP/HTTPS auto-detection for legacy loader shims, self-contained zero-dependency `dist/runtime/tools/build-remote-cli.cjs`, 2.2× faster analyzer) and `@extenra/host` npm tarball `acorn.cjs` packaging fix (supersedes unreleased tag `v6.0.3`) |
| [v6.0.3](RELEASE_NOTES_v6.0.3.md) | 2026-12-16 | Superseded prior to npm publishing by `v6.0.4` (`@extenra/host` tarball manifest fix) |
| [v6.0.2](RELEASE_NOTES_v6.0.2.md) | 2026-12-16 | Dynamic HTTP/HTTPS loopback `baseUrlFns` support for host post-write ConnectRPC (Antigravity `v2.41.1+` HTTP Language Server compatibility), aligned `WINDOW_ORIGIN`, SemVer-verified stale plugin update cache reconciliation, and faster, reliable in-app Remote Web bundle rebuilds |
| [v6.0.1](RELEASE_NOTES_v6.0.1.md) | 2026-12-16 | Security, concurrency, and static-analysis hardening patch for the `6.0.x` line: deeper cross-module static verification and convergence, hardened shared-world renderer and Remote Web isolation, non-blocking async Main runtime & atomic persistence parity, and synchronized `v6.0.1` Hub SRI and release assets |
| [v6.0.0](RELEASE_NOTES_v6.0.0.md) | 2026-12-15 | Clean-break major release (`AddonManifest.v4` only): multi-file modular CJS renderer bundles, cross-module `@extenra/sdk` static graph analysis and `--from-esm`, non-blocking async Main runtime I/O, single-boundary platform profiles, and `5.x` EOL transition |
| [v5.0.1](RELEASE_NOTES_v5.0.1.md) | 2026-12-14 | Final `5.x` release (EOL — critical security fixes only): security hardening, pure Node 24 atomic locking, 100× faster sound `@extenra/sdk` static analyzer, `@electron/asar` `^4.3.4`, Hub SRI & release asset parity, and full `AddonManifest.v3` SDK/doc sync |
| [v5.0.0](RELEASE_NOTES_v5.0.0.md) | 2026-12-08 | Major legacy compatibility cleanup: `AddonManifest.v3`-only runtime, standalone Acorn AST parser in `@extenra/sdk`, default-deny `settingsBridge.rejectSecrets`, null-prototype `sanitizeNetHeaders()`, and removal of v1/v2 adapters, bookmarklets, and V1 ASAR migration shims |
| [v4.1.0](RELEASE_NOTES_v4.1.0.md) | 2026-12-08 | Structured Fail-Closed host diagnostics (`diagnostic` + `ctx.security.sanitizeError()`), opt-in `settingsBridge.rejectSecrets`, pre-parse URL gate & DNS-pinned updaters, strict SemVer 2.0.0 Node 24 guards, and standalone `@extenra/sdk` packaging |
| [v4.0.1](RELEASE_NOTES_v4.0.1.md) | 2026-12-07 | Harden isolated-world and Remote Web primordial isolation, own-property host lookups, fail-fast Node 24 CLI guards, `@extenra/sdk` static verification & fallback parser, and JSDoc/SDK type contract parity |
| [v4.0.0](RELEASE_NOTES_v4.0.0.md) | 2026-12-07 | Raise minimum Node.js requirement to `>= 24.0.0` with fail-fast CLI guards, modernize core/runtime/SDK/scripts with Node 24 native APIs, and introduce JSDoc type contracts |
| [v3.10.3](RELEASE_NOTES_v3.10.3.md) | 2026-12-07 | End-to-end host & SDK plugin directory confinement, linear-time regex safety, ES2023+ context-sensitive fallback parser parity, sound static verification, quickstart alignment, and deterministic E2E synchronization |
| [v3.10.2](RELEASE_NOTES_v3.10.2.md) | 2026-12-06 | Transactional loopback port-lease cleanup rollback, strict main-process & SDK directory confinement, and unified ES2023+ ESTree static verification across Acorn and zero-dependency fallback modes |
| [v3.10.1](RELEASE_NOTES_v3.10.1.md) | 2026-12-06 | Isolate in-place plugin update staging outside `plugins/` to prevent `config.json` auto-disablement, and fix disabled-addon labels and `AddonManifest.v3` `configBridge` badges |
| [v3.10.0](RELEASE_NOTES_v3.10.0.md) | 2026-12-06 | Declarative single-server MCP refresh scope action (`refresh-server`) across Desktop IPC, compact thin shims, Remote Host Bridge, and `@extenra/sdk` test host |
| [v3.9.8](RELEASE_NOTES_v3.9.8.md) | 2026-12-06 | Fail-closed port-allocation snapshot preservation, coordinated update lifecycle disposal, expanded `@extenra/sdk` lexical-scope & mode parity, deterministic E2E synchronization, and verified zero unit-test temporary residue |
| [v3.9.7](RELEASE_NOTES_v3.9.7.md) | 2026-12-03 | End-to-end fail-closed entry & port-allocator path guards, isolated-world UI runtime hardening, scoped `@extenra/sdk` scanner parity for minified bundles, and responsive overlay clamping |
| [v3.9.6](RELEASE_NOTES_v3.9.6.md) | 2026-12-03 | Fail-closed atomic write recovery, Remote Bridge ancestor verification, branch-aware `@extenra/sdk` scanner parity, serialized storage TTL cleanup, and Korean doc parity |
| [v3.9.5](RELEASE_NOTES_v3.9.5.md) | 2026-12-02 | Complete full-chain filesystem & isolated-world confinement, atomic storage/port rollback, main-process/renderer caching optimizations, and `@extenra/sdk` scanner/workflow parity |
| [v3.9.4](RELEASE_NOTES_v3.9.4.md) | 2026-12-02 | Harden full-chain no-follow path confinement across main-process services/updaters, isolated-world fetch option cloning, port lease persistence rollback, and SDK scanner/test-host parity |
| [v3.9.3](RELEASE_NOTES_v3.9.3.md) | 2026-12-02 | Isolate conversation DOM views from host settings and section-action observers to prevent unintended scans and DOM mutations during message loading |
| [v3.9.2](RELEASE_NOTES_v3.9.2.md) | 2026-12-02 | Harden loopback port allocator integrity, Remote Web port routing, full-chain path confinement, isolated-world safety, compact Windows shims, and SDK scanner parity |
| [v3.9.1](RELEASE_NOTES_v3.9.1.md) | 2026-12-02 | Enable CORS reflection and `OPTIONS` preflight handling for browser extension auto-update checks on Remote Host Bridge bundles |
| [v3.9.0](RELEASE_NOTES_v3.9.0.md) | 2026-12-02 | Host-owned Dynamic Loopback Port Allocation Layer, `ctx.net` & `broker.ports` APIs, lease-bound header authentication, read-only Remote Web port resolution, and `@extenra/sdk` parity |
| [v3.8.4](RELEASE_NOTES_v3.8.4.md) | 2026-12-02 | Shared main-process path safety & atomic persistence consolidation, expanded live-browser I/O isolation, update normalization/channel checks, and SDK static verification parity |
| [v3.8.3](RELEASE_NOTES_v3.8.3.md) | 2026-12-02 | Strengthened live-browser runtime isolation for file exports/gestures, broader manifest upgrade boundary checks, ancestor config path verification, and expanded SDK static checks |
| [v3.8.2](RELEASE_NOTES_v3.8.2.md) | 2026-12-02 | Defense-in-depth hardening for trusted plugin updates, broadened permission checks, hardened renderer I/O, regular-file/lock guards, SDK static checks, and compact Windows thin shims |
| [v3.8.1](RELEASE_NOTES_v3.8.1.md) | 2026-12-02 | Clear stale pending host-restart banners and updateAvailable flags automatically once activated or superseded by CLI upgrade |
| [v3.8.0](RELEASE_NOTES_v3.8.0.md) | 2026-12-02 | Mobile-first Remote Web UX, desktop & mobile native Settings entry, auto-updating Host Bridge bundle distribution, mobile modal viewport fit, and Korean drawer localization |
| [v3.7.4](RELEASE_NOTES_v3.7.4.md) | 2026-12-01 | Preserve Desktop Addon Manager scroll position and viewport anchor alignment across trust actions and panel refreshes |
| [v3.7.3](RELEASE_NOTES_v3.7.3.md) | 2026-12-01 | Cross-process plugin synchronization lock, atomic host runtime rollback, and fallback initial `data/` copy parity |
| [v3.7.2](RELEASE_NOTES_v3.7.2.md) | 2026-12-01 | Security hardening across plugin self-updates, Main-Process trust approval, checksum integrity, file exports, CI workflows, and SDK checks |
| [v3.7.1](RELEASE_NOTES_v3.7.1.md) | 2026-12-01 | Windows-resilient atomic directory swap and retryable cleanup for plugin & host updates |
| [v3.7.0](RELEASE_NOTES_v3.7.0.md) | 2026-12-01 | Trusted-asset host self-updater, plugin auto-updates, `ctx.updates` API, and strict GitHub install verification |
| [v3.6.0](RELEASE_NOTES_v3.6.0.md) | 2026-12-01 | In-screen trust approval/revocation UI and zero-dependency GitHub repository addon installer |
| [v3.5.0](RELEASE_NOTES_v3.5.0.md) | 2026-12-01 | Expanded `AddonContextV3` APIs (`configBridge` backups, `AbortSignal`, host-bridge state, utilities) |
| [v3.4.0](RELEASE_NOTES_v3.4.0.md) | 2026-12-01 | Host-file durable `ctx.storage` persistence and ergonomic `ctx.settingsBridge` aliases |
| [v3.3.15](RELEASE_NOTES_v3.3.15.md) | 2026-12-01 | Defense-in-depth runtime hardening, Settings UI protections, and standardized bilingual documentation |
| [v3.3.14](RELEASE_NOTES_v3.3.14.md) | 2026-11-30 | Early runtime isolation across Desktop Addon Manager, Remote Web, and `@extenra/sdk` checks |
| [v3.3.13](RELEASE_NOTES_v3.3.13.md) | 2026-11-30 | Boundary isolation hardening across Desktop Addon Manager, MV3 storage, network policies, and SDK CLI |
| [v3.3.12](RELEASE_NOTES_v3.3.12.md) | 2026-11-30 | Declarative Main-Process scope actions (`ctx.configBridge.invokeAction()`) and OAuth state flows |
| [v3.3.11](RELEASE_NOTES_v3.3.11.md) | 2026-11-30 | Post-write host configuration refresh RPC and manual `ctx.configBridge.refresh()` API |
| [v3.3.10](RELEASE_NOTES_v3.3.10.md) | 2026-11-30 | Async renderer execution isolation, zero-dependency manifest validator, and expanded E2E suite |
| [v3.3.9](RELEASE_NOTES_v3.3.9.md) | 2026-11-30 | Cross-platform automated test verification across runtime, Remote Web adapters, CLI, and build scripts |
| [v3.3.8](RELEASE_NOTES_v3.3.8.md) | 2026-11-30 | Persistent Desktop host UI locale preference across restarts and multi-window synchronization |
| [v3.3.7](RELEASE_NOTES_v3.3.7.md) | 2026-11-30 | Hardened async runtime isolation and startup reconciliation stability fixes |
| [v3.3.6](RELEASE_NOTES_v3.3.6.md) | 2026-11-30 | Renderer hot-path performance optimizations for CSS validation and DOM observers |
| [v3.3.5](RELEASE_NOTES_v3.3.5.md) | 2026-11-30 | Section-action button stability across observer updates and cross-platform CI verification |
| [v3.3.4](RELEASE_NOTES_v3.3.4.md) | 2026-11-27 | Inline Settings page header layout spacing fix for language toggle clarity |
| [v3.3.3](RELEASE_NOTES_v3.3.3.md) | 2026-11-27 | Cryptographic token generation, linear-time parsing, deterministic sorting, and async reliability |
| [v3.3.2](RELEASE_NOTES_v3.3.2.md) | 2026-11-27 | Unified `[한국어 \| EN]` Settings Page locale switch and dynamic page title API (`getTitle`, `setTitle`) |
| [v3.3.1](RELEASE_NOTES_v3.3.1.md) | 2026-11-26 | Desktop `uiSectionTargets` loader serialization fix and section-action DOM matching improvements |
| [v3.3.0](RELEASE_NOTES_v3.3.0.md) | 2026-11-26 | OS-encrypted `ctx.secrets` vault API and host-side `secretHeaders` injection for `ctx.net.fetch` |
| [v3.2.1](RELEASE_NOTES_v3.2.1.md) | 2026-11-26 | Refined Tier-1 toast notifications, Tier-2 declarative overlays, and blurred modal backdrop scrim |
| [v3.2.0](RELEASE_NOTES_v3.2.0.md) | 2026-11-26 | Framework and SDK rebrand to Extenra (`extenra` and `@extenra/sdk`) with full profile compatibility |
| [v3.1.1](RELEASE_NOTES_v3.1.1.md) | 2026-11-26 | Private Network Access (PNA) preflight headers on Remote Host Bridge and HTTPS deployment guides |
| [v3.1.0](RELEASE_NOTES_v3.1.0.md) | 2026-11-26 | Host-managed Unified Remote Host Bridge pairing for `settingsBridge`, `configBridge`, and loopback |
| [v3.0.4](RELEASE_NOTES_v3.0.4.md) | 2026-11-26 | Modal viewport height clamping, internal scroll containers, and dynamic recentering |
| [v3.0.3](RELEASE_NOTES_v3.0.3.md) | 2026-11-26 | Inline rendering of `ctx.ui.registerSettingsPage` plugins inside the Desktop Settings pane |
| [v3.0.2](RELEASE_NOTES_v3.0.2.md) | 2026-11-26 | Fallback statusbar placement refinements and automatic light/dark theme detection |
| [v3.0.1](RELEASE_NOTES_v3.0.1.md) | 2026-11-26 | `AddonContextV3` capability polish, Settings sidebar integration, and user-approved HTTPS consent |
| [v2.5.0](RELEASE_NOTES_v2.5.0.md) | 2026-11-24 | Built-in Desktop Settings Addon Manager UI and persistent Remote Web visibility toggles |
| [v2.4.0](RELEASE_NOTES_v2.4.0.md) | 2026-11-24 | Per-surface content bounds and center-point API for viewport-aware overlays |
| [v2.3.0](RELEASE_NOTES_v2.3.0.md) | 2026-11-24 | Universal Remote Web host runtime (`antigravity-remote-web`) on a transport-neutral `HostBridgePort` |
| [v2.2.0](RELEASE_NOTES_v2.2.0.md) | 2026-11-23 | Bidirectional `settingsBridge.saveSettings()` persistence and centered modal portal positioning |
| [v2.1.0](RELEASE_NOTES_v2.1.0.md) | 2026-11-23 | Declarative unidirectional host settings bridge (`settingsBridge`) for `trusted` plugins |
| [v2.0.0](RELEASE_NOTES_v2.0.0.md) | 2026-11-23 | Content-addressed staged runtime, Isolated World `998`, closed Shadow DOM slots, and SHA-256 pinning |

For published release downloads and asset checksums, see [GitHub Releases](https://github.com/jaeseongs95/extenra/releases).
