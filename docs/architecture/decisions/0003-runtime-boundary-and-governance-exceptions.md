# ADR-0003: Runtime Boundary and Governance Exceptions

**English** | [한국어](0003-runtime-boundary-and-governance-exceptions.ko.md) · [Documentation Index](../../guide.md)

- **Status**: Accepted
- **Date**: 2026-12-20
- **Scope**: Main-process trusted hook loader, bundle emitter, `@extenra/sdk` test host, desktop host profile (`src/profiles/antigravity.js`), Git history policy, and release governance

## Context

Extenra enforces strict default-deny boundaries against arbitrary dynamic code execution, scattered OS-specific branches, mutable release history, and unreviewed publication. Several narrow architectural mechanisms and governance rules require explicit recorded boundaries so reviewers and contributors understand why they exist, how their blast radius stays constrained, and what triggers re-evaluation.

## Considered Options

1. **Retain `node:vm` across runtime boundaries and rewrite historical commits** — Preserves legacy `node:vm` execution paths and rewrites public Git history, but weakens static assurance against dynamic code evaluation and breaks published commit hashes, tag verification, downstream clones, and supply-chain provenance.
2. **Remove `node:vm` completely, isolate bounded module loading and OS profile checks, and enforce forward-only governance** — Eliminates `node:vm` from every runtime, SDK, and test file; confines dynamic module loading strictly to `module.createRequire` inside `src/runtime/main/trust-verifier.js` for SHA-256-verified snapshots and temporary `require()` cleanup in `packages/sdk/src/test-host.js`; isolates OS branching to `src/profiles/antigravity.js`; preserves already-published Git history; and gates every `main` merge, release tag, and npm publication behind independent verification.

## Decision Outcome

Chosen option: **Option 2**. The following four bounded policies apply:

### 1. Zero `node:vm` execution; bounded loading of SHA-256-verified main hooks and test harnesses

- **Zero `node:vm` baseline**: `node:vm` is fully removed from all runtime modules, SDK tooling, and test suites (zero `node:vm` files across runtime and tests).
- **Main-process trusted hooks (`src/runtime/main/trust-verifier.js`)**: When a user explicitly approves a `trusted` addon bundle against its SHA-256 digest in `trust-policy.json`, the trust verifier materializes the verified snapshot into a private temporary directory and loads hook modules using `module.createRequire` restricted solely to that file. The build-time AST gate (`scripts/build-runtime.js`) permits static `createRequire` property access strictly in `src/runtime/main/trust-verifier.js` and forbids `createRequire` everywhere else alongside `node:vm`/`vm`, `getBuiltinModule`, `eval`, `Function`, `dlopen`, dynamic `require()`, and dynamic `import()`.
- **Non-executing bundle syntax validation (`plugin-module-emitter.js`)**: The shared module emitter validates preprocessed renderer module bodies using the bundled Acorn parser without executing code and without `node:vm`.
- **SDK isolated test host harness (`packages/sdk/src/test-host.js`)**: `createTestHost()` writes the emitted bundle factory to a private temporary directory (`0o700`/`0o600`), loads it via standard `require()`, deletes the `require.cache` entry, and removes the temporary directory in `finally`.
- **Hard boundary**: Arbitrary untrusted network strings or unverified user inputs are never evaluated dynamically. Any expansion of `createRequire` beyond `src/runtime/main/trust-verifier.js` requires a new ADR.

### 2. OS-specific platform capability semantics isolated to the desktop host profile

- Desktop installer layouts and update-survival hooks vary inherently across Windows, macOS, and Linux (default application bundle paths, executable locations, and platform support for automatic post-update reconciliation).
- All platform branching stays strictly inside `src/profiles/antigravity.js` through explicit host profile fields and callbacks (`isEnabledForPlatform`, `resolveDetectOnly`), each accepting an injectable platform parameter for deterministic cross-OS unit testing.
- Core policies, adapters, and main-process runtime modules consume only those profile capabilities and do not inspect `process.platform` directly.

### 3. Non-rewriting policy for already-published Git history with forward-only commit hygiene

- Already-published Git commits and release tags on public branches are immutable. Rewriting published history (`filter-repo`, force-push) for non-secret historical naming artifacts would break commit hashes, tag verification, downstream clones, and supply-chain provenance.
- Historical commits already pushed without credentials, secrets, or exploit payloads are preserved intact without rewriting Git history.
- All new commits, branch names, pull request descriptions, release notes, and public documentation must maintain zero hygiene hits by prohibiting internal tracking identifiers, exploit details, and secret values.
- **Re-evaluation trigger**: If an actual credential, secret key, or active exploitable payload is ever committed, immediate secret revocation/rotation and coordinated security response override this non-rewrite default.

### 4. Mandatory independent review gate before `main` merge, tag, or release publication

- Merges to `main`, new release tags (such as `v6.0.5`), npm package publishes, and GitHub Release publications are held until a prior independent verification gate approves a fixed commit snapshot in a fresh review context separated from the implementing session.
- The gate verifies static and integrity checks, cross-OS CI results, public hygiene, and exact parity between live release artifacts/checksums and release notes before any version is marked published.
- Tags whose publication workflow halts before live release completion must be marked unpublished and superseded in release documentation rather than described as published.

## Consequences

- **Positive**:
  - Eliminates `node:vm` completely across runtime, SDK, and tests while maintaining SHA-256-verified main-hook loading, non-executing Acorn syntax validation, and isolated SDK test execution.
  - Confines OS-specific installer and updater behavior to one testable profile module (`src/profiles/antigravity.js`).
  - Protects published tag integrity and supply-chain provenance while preventing new hygiene regressions.
  - Ensures release notes, checksums, and live packages stay aligned across Desktop, Remote Web, and npm distributions.
- **Negative / Trade-offs**:
  - Static scans track the single `createRequire` allowlist entry in `src/runtime/main/trust-verifier.js` and `process.platform` inside `src/profiles/antigravity.js`; reviewers verify neither spreads into additional modules.
  - Historical published commit messages remain permanently readable in public Git history.
  - Independent gating adds a mandatory verification step before merges and releases.
