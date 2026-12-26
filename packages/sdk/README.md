# `@extenra/sdk`

Developer SDK for building modular **AddonManifest.v4** plugins targeting the **Extenra** (`extenra`) Desktop & Remote Web host framework.

- **Zero impact on host runtime**: Installed strictly as a `devDependency` in plugin repos (`extenra` runtime stays zero-dependency).
- **Full TypeScript definitions** (`index.d.ts`, `browser.d.ts`, `test-host.d.ts`, `test-harness.d.ts`) for `AddonManifestV4`, `AddonContextV3`, `PlacementSpec`, `TestHarnessV1`, and all 18 Tier-2 declarative UI primitives.
- **`defineAddon()` & `h()`**: Concise declarative UI tree helpers with static `visibleWhen`/`disabledWhen` predicates (zero dynamic code evaluation).
- **`createTestHost({ surface: 'desktop' | 'remote-web' })` & `dispose()`**: Boots the real renderer kernel in Node with `mountPlugin()`, `mountPluginDir()`, and `TestHarnessV1` snapshot/action helpers for Desktop/Remote parity testing.
- **`createKernelTestHarness(kernel, hostToken)` & `@extenra/sdk/test-harness`**: Zero-dependency read-only DTO harness (also exported from `@extenra/sdk` and bundled as a UMD/global browser helper at `dist/test-harness-browser.js`).
- **`extenra-addon` / `ag-addon` CLI**: `init`, `check`, `dev`, `build`, and `pack` with `--policy <1>` (`AnalyzerPolicyV1`), `--format <json|text>`, optional `--from-esm <dir>` static ESM-to-CJS transpilation, v4 manifest validation, cross-module static safety scanning, and per-file `SHA256SUMS.txt` generation.
