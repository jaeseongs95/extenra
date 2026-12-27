# ADR-0002: Clean-Break Multi-File Modular Renderer Addons (`AddonManifest.v4`)

**English** | [한국어](0002-multi-file-modular-renderer-addons.ko.md) · [Documentation Index](../../guide.md)

- **Status**: Accepted (`v6.0.0`)
- **Date**: 2026-12-13
- **Scope**: Extenra Desktop (`World 998`), Remote Web (Userscript / MV3), `@extenra/sdk`, and trust policy (`trust-policy.json`)

## Context

Prior releases (`v5.x` and earlier) loaded renderer addons as a single monolithic file (`entry.rendererScript`) pinned by a single file digest (`integrity.rendererSha256`). As plugins grew in UI complexity, localization, and state management, forcing every renderer plugin into one script file made modularity, reviewability, and multi-file source maintenance unnecessarily difficult while encouraging ad-hoc custom bundlers outside the host's static analysis boundary.

## Decision

Extenra `v6.0.0` introduces a clean-break modular renderer bundle architecture built on **`AddonManifest.v4`** (`schemaVersion: 4`) while preserving the **`apiVersion: 3` (`AddonContextV3`)** runtime API surface:

1. **Exclusive `entry.rendererBundle` contract**:
   - Every renderer addon declares `entry.rendererBundle = { rootDir, entryFile, format: "cjs" }` and pins its entire directory tree via a deterministic Merkle digest `integrity.rendererBundleSha256` (Domain-Separated SHA-256 over sorted normalized POSIX relative paths and per-file SHA-256 digests).
   - Legacy `schemaVersion: 3`, `entry.rendererScript`, `integrity.rendererSha256`, and legacy single-file trust records (`rendererSha256`) are removed and fail closed in `v6.0.0`.
2. **Zero-dependency in-memory bundle snapshot & sealed module loader**:
   - Host loaders capture every allowed `.js` and `.json` file under `rootDir` in a single atomic no-follow pass (`renderer-bundle-snapshot.js`), rejecting symlinks, junctions, hardlinks (`nlink > 1`), traversal, case collisions, and excessive file counts/sizes.
   - `plugin-module-emitter.js` compiles the snapshot into a lexical `registerModules(defineJs, defineJson)` factory using non-executing Acorn strict function-body syntax validation (zero `node:vm` dependency) and surface-specific shadowing parameters (`GM_*` shadowed on Remote Web).
   - The shared renderer kernel (`kernel.js`) executes the factory once through its staged module-bundle runner, seals the module registry permanently, resolves relative `require()` calls strictly within the bundle with prototype-safe structures, freezes JSON modules, and invokes the entry export with `AddonContextV3`.
3. **Cross-module static analysis & optional zero-dependency `--from-esm`**:
   - `@extenra/sdk` analyzes the full multi-file module graph (`analyzeModuleGraph`) for unsafe sinks and wrapper confinement across `require()` / `exports` boundaries.
   - Plugin authors who prefer writing ES modules can opt into `extenra-addon build --from-esm <dir>` (or `pack --from-esm <dir>`), which statically transpiles strict acyclic ESM graphs into standard CommonJS bundles without adding runtime dependencies.
4. **Trust policy `schemaVersion: 2`**:
   - `trust-policy.json` records `rendererMode: "bundle"` and `rendererBundleSha256`. Upgrading from `v5.x` requires re-approving trusted plugins once against their new `rendererBundleSha256`.

## Consequences

- **Positive**:
  - Plugins split naturally into focused `.js` and `.json` modules without external bundlers.
  - Desktop (`World 998`), Remote Web Userscripts/MV3, and `@extenra/sdk` `createTestHost().mountPluginDir()` share identical module loading semantics and integrity hashing.
  - Trust verification, Remote Bridge cache invalidation, and static AST inspection operate uniformly over the full bundle tree.
- **Trade-offs**:
  - Clean breaking change from `v5.x`: `AddonManifest.v3` manifests and `v5.x` trust pins are intentionally rejected by `v6.0.0` rather than silently coerced.
  - `5.x` (`v5.0.1`) is designated End of Life (critical security fixes only) in [SECURITY.md](../../../SECURITY.md).
