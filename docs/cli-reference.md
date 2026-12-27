# CLI and Configuration Reference

**English** | [한국어](cli-reference.ko.md) · [Documentation Index](guide.md)

This reference is the single source of truth for the `extenra` (`addon-host`) host CLI and the `@extenra/sdk` (`extenra-addon`, `ag-addon`) developer CLI.

## Host CLI (`extenra` / `addon-host`)

Invocation:

```bash
node bin/addon-host.js [options] <command>
# or when linked/installed locally in a project:
npm exec --no -- extenra [options] <command>
```

### Commands

| Command | Mutates State | Description |
| --- | :---: | --- |
| `--status` | No | Print a read-only JSON status report for the selected host profile |
| `--doctor` | No | Run read-only host integrity, conflict, and trust policy diagnostics |
| `--validate <manifest.json>` | No | Validate an `AddonManifest.v4` file against schema and policy rules |
| `--register <manifest.json>` | Yes | Validate and atomically register a plugin manifest in `addons.d/` |
| `--unregister <pluginId>` | Yes | Remove a registered plugin manifest from `addons.d/` |
| `--install-github <url> [--ref <ref>]` | Yes | Download, verify against `trusted-sources.json` & release checksums/signatures, and register an Extenra-compatible repository |
| `update check [--host \| --plugins \| --plugin <pluginId>]` | Yes | Check Extenra host & bound plugin updates against trusted GitHub Releases and refresh `update-state.json` |
| `update host [--ref <tag>] [--allow-downgrade]` | Yes | Stage a verified Extenra runtime release into `runtime/<sha8>/` and atomically swap `addon-host-loader.js` |
| `update plugin <pluginId> [--ref <tag>] [--allow-downgrade]` | Yes | Update a source-bound plugin from an immutable GitHub Release (preserves `data/`, never drops trust gates) |
| `update bind <pluginId> <url>` | Yes | Bind a registered plugin to a trusted GitHub repository source in `plugin-sources.json` |
| `trust-source list` | No | Inspect `trusted-sources.json` allowlist, host source, and auto-update preferences |
| `trust-source add-owner <owner>` | Yes | Add a GitHub owner/org to `trusted-sources.json` |
| `trust-source remove-owner <owner>` | Yes | Remove a GitHub owner/org from `trusted-sources.json` |
| `trust-source add-repo <owner/repo> [opts]` | Yes | Add a repository entry (`--pubkey <pem>`, `--require-sig`, `--plugin-ids <a,b>`) |
| `trust-source remove-repo <owner/repo>` | Yes | Remove a repository entry from `trusted-sources.json` |
| `--install [--refresh-orig]` | Yes | Stage runtime artifacts and install the shared desktop host bootstrap hook |
| `--upgrade [--refresh-orig]` | Yes | Upgrade staged runtime artifacts and loader shim from an earlier version |
| `--reconcile [--handoff] [--relaunch]` | Yes | Idempotently restore host bootstrap after a native desktop app update |
| `--launch` | Yes | Run `--reconcile` while closed, then launch the target desktop app |
| `--rollback [--force]` | Yes | Restore the original host `app.asar` byte-identically from backup |
| `trust approve <pluginId>` | Yes | Record SHA-256 digest pins for a `trusted` plugin in `trust-policy.json` |
| `trust revoke <pluginId>` | Yes | Revoke a plugin's SHA-256 trust approval |
| `trust list` | No | List approved plugin SHA-256 trust pins |
| `--build-remote [options]` | Yes | Build universal Remote Web userscript, host library, and MV3 extension artifacts |
| `--build-addon-userscript --manifest <file>` | Yes | Build a standalone public HTTPS `@require` `<pluginId>.user.js` and `.meta.js` |
| `--serve-remote [--once] [--ttl 300]` | No | Start an ephemeral tokenized same-Wi-Fi LAN transfer server with terminal QR |
| `--version`, `-v` | No | Print the installed Extenra version |
| `--help`, `-h` | No | Print CLI usage summary |

### Global and Build Options

| Option | Default | Applies To | Description |
| --- | --- | --- | --- |
| `--profile <alias\|path>` | `desktop` | All commands | Select built-in alias (`desktop`, `remote-web`) or custom `HostProfile` module path |
| `--refresh-orig` | `false` | `--install`, `--upgrade` | Archive the prior `.orig` backup when a host updates its build hash under the same version |
| `--force-macos` | `false` | `--install`, `--upgrade`, `--reconcile` | Explicit opt-in flag when patching macOS app bundles whose code signature requires local re-signing |
| `--force` | `false` | `--rollback` | Force rollback even if the patched `app.asar` hash differs from the recorded digest |
| `--allow-downgrade` | `false` | `update host`, `update plugin` | Explicitly permit installing a verified release older than the currently active SemVer |
| `--plugin <pluginId>` | None | `update check` | Restrict an update check to a single registered plugin |
| `--handoff` | `false` | `--reconcile` | Run update-survival handoff mode waiting for the exiting host process before reconciling |
| `--parent-pid <pid>` | None | `--reconcile --handoff` | Host process PID to wait on before modifying `app.asar` |
| `--wait-timeout <ms>` | Profile default | `--reconcile --handoff` | Maximum wait duration (ms) for parent host process exit |
| `--ack-file <path>` | None | `--reconcile --handoff` | Confined handoff acknowledgement file path signaling readiness to the exiting host |
| `--prev-bundle-sha <sha256>` | None | `--reconcile --handoff` | Prior host bundle SHA-256 used to detect whether an app update occurred |
| `--out-dir <path>` | Profile default | `--build-remote`, `--build-addon-userscript` | Target directory for Remote Web build outputs |
| `--no-addons` | `false` | `--build-remote` | Emit a zero-addon host-only Remote Web bundle |
| `--update-base-url <https-url>` | Profile default | `--build-remote`, `--build-addon-userscript` | HTTPS base URL for `@updateURL` and `@downloadURL` headers |
| `--host-lib-url <https-url>` | Latest Extenra release | `--build-addon-userscript` | HTTPS `@require` host library URL (supports `#sha256=<64-hex>` integrity pinning) |
| `--host-lib-sha256 <64-hex>` | None | `--build-addon-userscript` | Explicit SHA-256 hex digest pinned onto `@require` host library URL |
| `--host-lib-file <path>` | None | `--build-addon-userscript` | Local host library file used to compute the pinned `#sha256=` SRI hash |
| `--namespace <https-url>` | Repo URL | `--build-addon-userscript` | Single-line HTTP(S) `@namespace` URI for generated modular userscripts |
| `--plugin-dir <path>` | Manifest parent | `--build-addon-userscript` | Explicit plugin root directory for resolving relative entry scripts |
| `--allow-unpinned-trusted` | `false` | `--build-addon-userscript` | Allow `trusted` metadata when building local modular userscripts without a `trust-policy.json` |
| `--connect <hostname>` | None | `--build-addon-userscript` | Repeatable public FQDN `@connect` entry (wildcards rejected) |
| `--grant-xhr` | `false` | `--build-addon-userscript` | Include `@grant GM_xmlhttpRequest` for standalone HTTPS calls |
| `--include-offline-config-bridge` | `false` | `--build-remote` | Include `configBridge`-declaring plugins in Remote Web builds |
| `--include-settings-snapshots` | `false` | `--build-remote` | Embed sanitized initial snapshots for approved `settingsBridge` plugins |
| `--once` | `false` | `--serve-remote` | Stop the LAN transfer server immediately after the first `.user.js` download |
| `--ttl <seconds>` | `300` | `--serve-remote` | Auto-shutdown timeout for the ephemeral LAN server |

## Developer SDK CLI (`extenra-addon` / `ag-addon`)

Invocation:

```bash
node packages/sdk/bin/ag-addon.js <command> [--manifest <path>] [dir] [pluginId]
# or when @extenra/sdk is installed as a project devDependency:
npm exec --no -- extenra-addon <command> [--manifest <path>] [dir] [pluginId]
```

Manifest auto-discovery checks `addon-manifest.v4.json` and `addon-manifest.json` in `[dir]` (failing closed with `ERR_AMBIGUOUS_MANIFEST` if both exist unless `--manifest <path>` is passed).

| Command | Arguments | Description |
| --- | --- | --- |
| `init` | `[dir] [pluginId]` | Scaffold a starter modular `AddonManifest.v4` plugin (`addon-manifest.json`, `src/index.js`, `src/ui.js`) after validating `pluginId` |
| `check` | `[--manifest <path>] [--policy <1>] [--format <json|text>] [dir]` | Validate manifest schema (fail-closed), bundle path/symlink/hardlink confinement, and cross-module static script safety |
| `dev` | `[--manifest <path>] [--policy <1>] [--format <json|text>] [dir]` | Run validation checks in development mode |
| `build` | `[--manifest <path>] [--from-esm <esmDir>] [--policy <1>] [--format <json|text>] [dir]` | Validate (optionally transpiling strict acyclic ESM sources to CommonJS) and emit `dist/` (`addon-manifest.json`, `rendererBundle` files, optional `mainHookScript`, and `SHA256SUMS.txt`) |
| `pack` | `[--manifest <path>] [--from-esm <esmDir>] [--policy <1>] [--format <json|text>] [dir]` | Validate and emit a release-ready `dist/` bundle with `rendererBundleSha256`, optional `mainHookBundleSha256`, and per-file `SHA256SUMS.txt` |

SDK `check`/`dev`/`build`/`pack` flags:

- `--policy <1>`: Select the versioned analyzer policy contract (`1`, default `1`; unsupported versions fail closed with `ERR_SDK_UNSUPPORTED_POLICY_VERSION`).
- `--format <json|text>`: Choose structured JSON (default) or human-readable text diagnostics output (`init` supports JSON output only).

## Host Data Files

Under the active host profile data directory (for the default Antigravity profile: `~/.gemini/antigravity/`):

| File / Directory | Ownership | Purpose |
| --- | --- | --- |
| `addons.d/<pluginId>.json` | Host CLI | Registered plugin manifests |
| `trust-policy.json` | Host CLI | Approved SHA-256 digest pins for `trusted` plugins |
| `trusted-sources.json` | Host CLI / Admin UI | Trusted GitHub owners/repos, optional Ed25519 public keys, and auto-update policy |
| `plugin-sources.json` | Host CLI / Admin UI | Bound GitHub source & verified metadata per installed plugin |
| `update-state.json` | Host Main Process (reserved) | Cached host & plugin update status and staged host restart banner |
| `runtime/<buildSha8>/` | Host CLI | Immutable content-addressed staged runtime files |
| `addon-host-loader.js` | Host CLI | Thin desktop bootstrap shim pointing to the active staged runtime |
| `backups/` | Host CLI | Stored `.orig` host bundles and retention metadata |
| `host-preferences.json` | Host Main Process (reserved) | Persistent desktop UI locale and host-owned dynamic network approvals |
| `remote-bridge.json` | Host Main Process (reserved) | Remote Host Bridge bind address, port, public HTTPS URL, and Bearer token |
| `remote-preferences.json` | Host Admin UI | Per-plugin Remote Web enablement toggles |
| `remote-dist/` | Host CLI / Admin UI | Generated Remote Web userscript, host library, and MV3 extension files |

## Common Error Codes

| Error Code | Category | Meaning |
| --- | --- | --- |
| `ERR_TARGET_LOCKED_APP_RUNNING` | Desktop Lifecycle | Target desktop app holds a file lock on `app.asar` |
| `ERR_ORIG_BUILD_MISMATCH` | Desktop Lifecycle | Host `app.asar` build hash changed under an existing version string |
| `ERR_LEGACY_DIRECT_PATCH_DETECTED` | Desktop Lifecycle | Unmanaged direct host patches detected in `app.asar`; restore a clean host bundle before installing |
| `ERR_TRUST_APPROVAL_REQUIRED` | Trust Policy | A `trusted` plugin has no matching SHA-256 pin in `trust-policy.json` |
| `ERR_TRUST_POLICY_READ_FAILED` | Trust Policy | `trust-policy.json` is corrupt or unreadable |
| `ERR_UNTRUSTED_ASSET_SOURCE` | Trusted Updates | Repository owner/repo is not permitted by `trusted-sources.json` |
| `ERR_UNTRUSTED_NO_RELEASE` | Trusted Updates | Strict release policy requires a published non-draft immutable GitHub Release |
| `ERR_ASSET_SIGNATURE_INVALID` | Trusted Updates | Detached Ed25519 signature failed verification against the pinned public key |
| `ERR_UPDATE_DOWNGRADE_BLOCKED` | Trusted Updates | Candidate version is equal to or older than the currently installed SemVer |
| `ERR_ORIGIN_NOT_ALLOWED` | Remote Web | Current page origin is not on the profile HTTPS allowlist |
| `ERR_REMOTE_HOST_NOT_CONNECTED` | Remote Bridge | Requested desktop-bridged API requires an active Remote Host Bridge pairing |
| `ERR_RESERVED_HOST_EVENT_TOPIC` | Event Bus | Non-host plugin attempted to emit on the reserved `host:*` namespace |
