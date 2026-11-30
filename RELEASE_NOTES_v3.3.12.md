# Extenra v3.3.12 Release Notes

## Highlights
- **Main-Process Declarative Scope Actions (`ctx.configBridge.invokeAction(scopeId, actionId, payload?)`)**
  - Added zero-dependency, vendor-independent Main Process scope action executor (`src/runtime/main/config-scope-actions.js`) and extended `src/runtime/main/config-post-write-rpc.js` with bounded JSON ConnectRPC (`invokeLoopbackConnectRpcJson`) and sibling method derivation (`deriveSiblingRpcSpec`).
  - Declared `scopeActions` on `antigravity:mcp-config` in `src/profiles/antigravity.js`:
    - `get-states` (`ro`): Queries `GetMcpServerStates` and returns a redacted state map (`status`, `toolCount`, `hasAuthToken`, `needsAuth`, redacted `error`) with zero raw `authUrl` or OAuth token leakage.
    - `start-oauth` (`rw`): Invokes `StartMcpOAuthSignIn` (with `GetMcpServerStates` `authUrl` fallback), validates OAuth URLs (`https:` or loopback `http:` only), opens the external browser on Desktop (`allowOpenExternal: true`), and returns `{ authUrl, openedExternal: false }` on Remote Web (`allowOpenExternal: false`) so remote clients open the URL locally.
    - `complete-oauth` (`rw`): Invokes `CompleteMcpOAuth` and runs best-effort `RefreshMcpServers`.
    - `disconnect-oauth` (`rw`): Invokes `DisconnectMcpOAuth` and runs best-effort `RefreshMcpServers`.
  - Enforces strict `ro`/`rw` capability intersection and per-scope action allowlists across Desktop IPC (`addon-host:v2:config-action`), Remote Host Bridge (`POST /v1/config/action`), preload/kernel/context-v3, remote web adapters, and `@extenra/sdk` (`createTestHost` `onConfigScopeAction` + TypeScript definitions).
  - Compacted `scopeActions` serialization (`compactScopeActionsForShim` + multi-pass suffix hoisting in `src/adapters/electron/host-loader-builder.js`) to maintain the strict `< 4096 B` thin shim budget across Windows and Linux CI paths.
- **Verification Results**
  - Local `npm run test:all` (including new `test/unit/v3312-config-scope-actions.test.js` `TC-V3312-01..07`): **PASS** (`check:solid` 68 files 0 violations, `check:runtime` 37 files 0 AST, 279 unit/Electron E2E + 4/4 Remote E2E + Isolated Zero-`node_modules` E2E).
  - 2-OS GitHub Actions CI (`ubuntu-latest`, `windows-latest`) & Official SonarQube (zero exclusions/suppressions): **Quality Gate `OK`** · `A/A/A/A` · `0` Open Issues · `0` Warnings · **New Coverage `86.2%`** · **New Duplication `0.0%`** · **Overall Coverage `96.8%`**.
