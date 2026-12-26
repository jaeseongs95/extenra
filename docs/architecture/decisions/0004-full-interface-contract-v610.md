# ADR-0004: Full Interface Contract Architecture

**English** | [한국어](0004-full-interface-contract-v610.ko.md) · [Documentation Index](../../guide.md)

- **Status**: Accepted
- **Date**: 2026-12-26
- **Scope**: Runtime API (`AddonContextV3`), public test harness contract (`TestHarnessV1`), versioned static analyzer contract (`AnalyzerPolicyV1`), SDK test host loading, Tier-2 overlay encapsulation, and release governance
- **Supersedes**: Dynamic temporary `.cjs` loading policy in [ADR-0003](0003-runtime-boundary-and-governance-exceptions.md) (Section 1 SDK test host clause)

## Context

Prior versions separated addon production code cleanly behind `AddonContextV3`, yet two consumer-facing boundaries still exposed host implementation details:

1. Addon test suites relied on internal DOM markers and open Shadow DOM traversal because no public read-only test query and action contract existed.
2. Static analyzer diagnostics and limit rules had no versioned public contract, so internal folding refinements could unexpectedly break compatible addons without a structured rule identifier or migration tier.
3. The standalone SDK test host generated temporary `.cjs` files to load addon bundles in memory, which conflicted with static zero-dynamic-module-loading discipline.

## Considered Options

1. **Keep internal DOM hooks and unversioned analyzer messages** — Avoids contract work, but forces every addon test suite to break whenever host encapsulation tightens and blurs confirmed sink violations with analyzer limits.
2. **Establish a three-layer interface contract with static test loading and closed Tier-2 overlays** — Formalizes runtime, test-harness, and static-analysis contracts with explicit versioning, eliminates temporary `.cjs` generation from `packages/sdk/src/test-host.js`, and enforces closed Shadow DOM isolation across Tier-2 schema overlays while keeping public DTO queries strictly masked and immutable.

## Decision Outcome

Chosen option: **Option 2**. Four architectural invariants apply:

### 1. Three-layer public interface contract

- **Runtime layer (`AddonContextV3`)**: Addons interact solely through capability-gated namespaces (`ctx.ui`, `ctx.dom`, `ctx.storage`, `ctx.settings`, `ctx.configBridge`, `ctx.net`, `ctx.secrets`, `ctx.files`, `ctx.events`, `ctx.lifecycle`). Internal `data-addon-host-*` markers are not part of the contract.
- **Test harness layer (`TestHarnessV1`)**: `@extenra/sdk/test-host` and the dual CJS/browser UMD harness (`packages/sdk/dist/test-harness-browser.js`) expose `testHarnessVersion: 1` with deep-frozen JSON-serializable DTO snapshots (`getToasts`, `getDialogs`, `getOverlays`, `getOverlayState`, `getOverlayNode`, `getStatusItems`, `getSectionActions`, `getSettingsPages`, `getSettingsUiState`, `getCommands`, `getErrors`, `getMountedArtifactSummary`) and trusted-event pipeline helpers (`dismissToast`, `triggerToastAction`, `respondDialog`, `triggerOverlayNode`, `closeOverlay`). Password fields and prompts mask sensitive values (`null`) regardless of casing or padding.
- **Static analysis layer (`AnalyzerPolicyV1`)**: `packages/sdk/src/analyzer-policy.js` acts as the single source of truth shared by `ag-addon check` and `scripts/build-remote.js`, emitting versioned `policyVersion: 1` / `policyRevision: '1.0'` results and structured `diagnostics[]` classified into `CONFIRMED_SINK`, `DYNAMIC_TARGET`, and `ANALYZER_LIMIT` tiers alongside the allowlisted export MIME types. Unsupported `--policy` values fail closed.

### 2. Static factory-map and on-disk loading in `packages/sdk/src/test-host.js`

- `createTestHost()` no longer emits temporary `.cjs` modules or calls `require(tmpFile)` for in-memory bundle loading.
- In-memory bundles execute through a static `(module, exports, require)` factory map, while `mountPluginDir()` resolves verified on-disk modules directly and cleans up mounted state completely on `dispose()`.

### 3. Closed Shadow DOM encapsulation on Tier-2 schema overlays and inline settings

- Schema-driven Tier-2 overlays and non-canvas inline settings pages attach `closed` Shadow DOM roots, return `element: null` and `bodyEl: null` on addon handles, return `null` from `getElementById()`, and expose only a frozen read-only `attributionBadge` facade.
- Automated verification observes overlay state, focus, and placement through `TestHarnessV1` DTOs and Chromium trusted input events rather than piercing internal shadow roots.

### 4. Quality gates and forward-only release scope

- Feature verification enforces build determinism, zero-dependency AST scanning, strict cross-OS CI, Linux non-root execution, public security hygiene, and SonarQube quality gates (Quality Gate `OK`, zero open issues/hotspots/warnings, duplication `< 1.0%`, and Overall/New Code coverage `>= 85.0%`).
- Branch merges to `main`, package version bumps, tags, npm publications, and live release edits remain gated on explicit release authorization after independent review.

## Consequences

- **Positive**:
  - Addons and their test suites decouple completely from host DOM markers and Shadow DOM modes.
  - Analyzer diagnostics stay machine-readable, versioned, and clearly separated between confirmed violations and static limits.
  - Removing temporary `.cjs` generation eliminates dynamic file-backed loading inside the SDK test host.
  - Sensitive prompt and overlay password values remain masked in public test DTOs.
- **Negative / Trade-offs**:
  - Addon tests that previously queried internal host selectors must migrate to `TestHarnessV1` APIs.
  - Both desktop (`dist/runtime/renderer/kernel-bundle.cjs`) and browser harness (`packages/sdk/dist/test-harness-browser.js`) bundles must stay synchronized with `testHarnessVersion`.
