# Extenra v3.3.11 Release Notes

## Highlights
- **Immediate Host MCP Server Refresh After `antigravity:mcp-config` Writes**
  - Added zero-dependency, vendor-independent Main Process loopback ConnectRPC post-write runner (`src/runtime/main/config-post-write-rpc.js`) and declarative `postWriteRpc` descriptor on `antigravity:mcp-config` in `src/profiles/antigravity.js` (`POST https://127.0.0.1:<port>/exa.language_server_pb.LanguageServerService/RefreshMcpServers`, `{"shallow":false}`, 8s timeout).
  - Reads Language Server port and admin CSRF token strictly in Main Process memory (`require.cache`), exposing zero tokens or World 0 access to plugins or renderers, and requiring zero new ASAR patches.
  - Extended `ctx.configBridge.write()` results on `postWriteRpc`-enabled scopes with `hostRefreshed` (`boolean`) and `hostRefreshReason` (`string | null`) across both Desktop IPC (`addon-host:v2:config-write`) and Remote Host Bridge (`POST /v1/config/write`), preserving committed file write `ok: true` even when best-effort refresh fails or times out.
- **Manual / Retry Host Refresh API (`ctx.configBridge.refresh(scopeId)`) & `@extenra/sdk` Parity**
  - Added `ctx.configBridge.refresh(scopeId)` across Desktop IPC (`addon-host:v2:config-refresh`), Remote Host Bridge (`POST /v1/config/refresh`), preload/kernel/context-v3, remote web adapters, and `@extenra/sdk` (`createTestHost` `onConfigScopeRefresh` option + TypeScript types).
  - Compacted default `configScopes` / profile serialization in `src/adapters/electron/host-loader-builder.js` so the generated `addon-host-loader.js` thin shim stays strictly `< 4096 B` on both Windows and Linux CI paths.
- **Verification Results**
  - Local `npm run test:all` (including new `test/unit/v3311-config-post-write-refresh.test.js` `TC-V3311-01..06`): **PASS** (`check:solid` 67 files 0 violations, `check:runtime` `buildSha8: ed65e3cc` 36 files 0 AST, 272 unit/Electron E2E + 4/4 Remote E2E + Isolated E2E).
  - Local `npm run test:coverage`: **Line `98.79%`** · **Branch `92.14%`** · **Function `96.80%`**.
  - 2-OS GitHub Actions CI (`ubuntu-latest`, `windows-latest`) & Official SonarQube (zero exclusions/suppressions): **Quality Gate `OK`** · `A/A/A/A` · `0` Open Issues · `0` Warnings · **Overall Coverage `97.0%`**.
