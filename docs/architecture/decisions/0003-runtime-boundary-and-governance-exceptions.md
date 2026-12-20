# ADR-0003: Runtime Boundary and Governance Exceptions

**English** | [한국어](0003-runtime-boundary-and-governance-exceptions.ko.md) · [Documentation Index](../../guide.md)

- **Status**: Accepted
- **Date**: 2026-12-20
- **Scope**: Main-process trusted hook loader, bundle emitter, `@extenra/sdk` test host, desktop host profile (`src/profiles/antigravity.js`), Git history policy, and release governance

## Context

Extenra enforces strict default-deny boundaries against arbitrary dynamic code execution, scattered OS-specific branches, mutable release history, and unreviewed publication. Several narrow architectural mechanisms and governance rules require explicit recorded boundaries so reviewers and contributors understand why they exist, how their blast radius stays constrained, and what triggers re-evaluation.

## Considered Options

1. **Reject every `node:vm` call, OS check, and published commit unconditionally** — Eliminates all boundary decisions, but breaks in-memory verification of trusted main-process hooks (forcing disk re-reads after hashing), breaks exact V8 function-body syntax validation without external dependencies, degrades cross-realm SDK test fidelity, removes desktop installer path and updater support, or forces disruptive Git history rewrites on published tags.
2. **Adopt narrow, explicitly bounded mechanisms and forward-only governance** — Restricts each mechanism to a single named boundary with fail-closed guards, keeps already-published Git history immutable for non-secret artifacts, and gates every future merge, tag, and publication behind independent verification.

## Decision Outcome

Chosen option: **Option 2**. The following four bounded policies apply:

### 1. In-memory loading of SHA-256-verified main hooks and isolated-realm harnesses

- **Main-process trusted hooks**: When a user explicitly approves a `trusted` addon bundle against its SHA-256 digest in `trust-policy.json`, the main-process trust verifier loads hook modules strictly from the already-verified in-memory bundle snapshot rather than re-reading files from disk. This avoids post-verification disk TOCTOU replacement, restricts built-in module imports to an explicit allowlist, resolves relative imports solely within the verified snapshot, and shadows `process` inside the hook wrapper.
- **Non-executing bundle syntax validation**: The shared module emitter parses preprocessed renderer module bodies as strict V8 function bodies before emission, validating runtime syntax without executing module code and without adding external runtime dependencies.
- **SDK isolated test host harness**: `@extenra/sdk`'s `createTestHost()` mounts multi-file local addon bundles into an in-memory registration factory to mirror the real desktop and remote-web module-loading lifecycle and preserve cross-realm boundary test fidelity.
- **Hard boundary**: Arbitrary untrusted network strings or unverified user inputs are never evaluated dynamically. Any expansion of these boundaries beyond verified snapshots, non-executing syntax validation, or local test harnesses requires a new ADR.

### 2. OS-specific platform capability semantics isolated to the desktop host profile

- Desktop installer layouts and update-survival hooks vary inherently across Windows, macOS, and Linux (default application bundle paths, executable locations, and platform support for automatic post-update reconciliation).
- All platform branching stays strictly inside `src/profiles/antigravity.js` through explicit host profile fields and callbacks (`isEnabledForPlatform`, `resolveDetectOnly`), each accepting an injectable platform parameter for deterministic cross-OS unit testing.
- Core policies, adapters, and main-process runtime modules consume only those profile capabilities and do not inspect `process.platform` directly.

### 3. Non-rewriting policy for already-published Git history with forward-only commit hygiene

- Already-published Git commits and release tags on public branches are immutable. Rewriting published history (`filter-repo`, force-push) for non-secret historical naming artifacts would break commit hashes, tag verification, downstream clones, and supply-chain provenance.
- Historical commit messages containing internal symbol names without credentials, secrets, or exploit payloads remain intact under this policy.
- All new commits, branch names, pull request descriptions, release notes, and public documentation are subject to forward-only hygiene checks prohibiting internal tracking identifiers, exploit details, and secret values.
- **Re-evaluation trigger**: If an actual credential, secret key, or active exploitable payload is ever committed, immediate secret revocation/rotation and coordinated security response override this non-rewrite default.

### 4. Mandatory independent review gate before `main` merge, tag, or release publication

- Every merge to `main`, release tag, npm package publish, and GitHub Release publication requires a prior independent verification gate executed in a fresh review context separated from the implementing session against a fixed commit snapshot.
- The gate verifies static and integrity checks, cross-OS CI results, public hygiene, and exact parity between live release artifacts/checksums and release notes before any version is marked published.
- Tags whose publication workflow halts before live release completion must be marked unpublished and superseded in release documentation rather than described as published.

## Consequences

- **Positive**:
  - Preserves TOCTOU-free in-memory main-hook verification, zero-dependency syntax checking, and faithful SDK cross-realm testing.
  - Confines OS-specific installer and updater behavior to one testable profile module (`src/profiles/antigravity.js`).
  - Protects published tag integrity and supply-chain provenance while preventing new hygiene regressions.
  - Ensures release notes, checksums, and live packages stay aligned across Desktop, Remote Web, and npm distributions.
- **Negative / Trade-offs**:
  - Static scans flag `node:vm` and `process.platform` inside the three documented boundary files; reviewers verify that usage remains confined to this ADR rather than spreading into new modules.
  - Historical published commit messages remain permanently readable in public Git history.
  - Independent gating adds a mandatory verification step before merges and releases.
