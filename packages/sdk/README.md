# `@extenra/sdk`

Developer SDK for building modular **AddonManifest.v4** plugins targeting the **Extenra** (`extenra`) Desktop & Remote Web host framework.

- **Zero impact on host runtime**: Installed strictly as a `devDependency` in plugin repos (`extenra` runtime stays zero-dependency).
- **Full TypeScript definitions** (`index.d.ts`) for `AddonManifestV4`, `AddonContextV3`, `PlacementSpec`, and all 18 Tier-2 declarative UI primitives.
- **`defineAddon()` & `h()`**: Concise declarative UI tree helpers with static `visibleWhen`/`disabledWhen` predicates (zero `eval`).
- **`createTestHost({ surface: 'desktop' | 'remote-web' })`**: Boots the real renderer kernel in Node with `mountPlugin()` and `mountPluginDir()` for Desktop/Remote parity testing.
- **`extenra-addon` / `ag-addon` CLI**: `init`, `check`, `dev`, `build`, and `pack` (including optional `--from-esm <dir>` static ESM-to-CJS transpilation) with v4 manifest validation, cross-module static safety scanning, and per-file `SHA256SUMS.txt` generation.
