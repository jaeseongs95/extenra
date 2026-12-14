# Installation and Operations Guide

**English** | [한국어](installation-and-operations.ko.md) · [Documentation Index](guide.md)

This guide covers day-to-day operational tasks for Extenra desktop and Remote Web hosts: installation, upgrading, auto-update reconciliation, SHA-256 trust pinning, Remote Host Bridge pairing, and rollback.

For the full list of CLI commands and flags, see [CLI and Configuration Reference](cli-reference.md).

## Prerequisites

- Node.js `>= 24.0.0`
- Target desktop host application closed before running `--install`, `--upgrade`, `--reconcile`, or `--rollback`

## Install Extenra on Desktop

1. Close the target desktop application completely.
2. Run diagnostics to confirm no conflicting legacy patches exist:

   ```bash
   node bin/addon-host.js --doctor
   ```

3. Install the shared host bootstrap hook and staged runtime:

   ```bash
   node bin/addon-host.js --install
   ```

   If `--doctor` reports unmanaged direct patches in `app.asar`, reinstall or restore the clean desktop host bundle before running `--install`.

4. Verify installation health:

   ```bash
   node bin/addon-host.js --doctor
   ```

   Confirm `"healthy": true` and `"status": "INSTALLED"`, then start the desktop application.

## Upgrade Extenra

1. Close the target desktop application.
2. Stage the new runtime build and update the host loader:

   ```bash
   node bin/addon-host.js --upgrade
   ```

3. If you also use Remote Web, rebuild the Remote Web artifacts:

   ```bash
   node bin/addon-host.js --profile remote-web --build-remote
   ```

4. Verify both surfaces report `"healthy": true`:

   ```bash
   node bin/addon-host.js --doctor
   node bin/addon-host.js --profile remote-web --doctor
   ```

## Reconcile After Native App Auto-Updates

When the target desktop application replaces its `app.asar` during a vendor auto-update, restore Extenra idempotently while keeping intentional rollbacks intact:

```bash
node bin/addon-host.js --reconcile
```

To reconcile and launch the desktop application in one step:

```bash
node bin/addon-host.js --launch
```

If an installer updates the same application version string with a new build hash, archive the previous original backup and refresh it explicitly:

```bash
node bin/addon-host.js --install --refresh-orig
```

## Register and Approve Trusted Plugins

1. Validate and register a plugin manifest:

   ```bash
   node bin/addon-host.js --validate /path/to/plugin/addon-manifest.json
   node bin/addon-host.js --register /path/to/plugin/addon-manifest.json
   ```

2. Plugins declaring `trustLevel: "trusted"` (or privileged capabilities such as `settingsBridge`, `configBridge`, `mainHook`, `document-transform`, or `localLoopback`) require explicit SHA-256 trust approval:

   ```bash
   node bin/addon-host.js trust approve <pluginId>
   ```

3. Inspect active trust pins or revoke a plugin:

   ```bash
   node bin/addon-host.js trust list
   node bin/addon-host.js trust revoke <pluginId>
   ```

4. Re-run `node bin/addon-host.js --doctor` and confirm `"unapprovedTrustedAddons": []`.

## Pair Remote Web with the Desktop Remote Host Bridge

1. Open the desktop app's **Settings -> Addon Manager** and enable **Remote Host Bridge** (defaults to `127.0.0.1:19384`).
2. For external or mobile browsers, place an HTTPS reverse proxy or tunnel in front of `127.0.0.1:19384` (never expose plain HTTP publicly) and set the **Public HTTPS URL** field.
3. Click **Copy Pairing Code** to copy the one-line pairing credential directly to the clipboard from the Main Process.
4. Open the Remote Web drawer's **Host Bridge** tab, paste the pairing code, and click **Connect**.

## Roll Back to the Original Host Bundle

1. Close the target desktop application.
2. Restore the original `app.asar` byte-identically:

   ```bash
   node bin/addon-host.js --rollback
   ```

   If `app.asar` was externally modified after patching, inspect the state first and pass `--force` only if you intend to overwrite it with the stored `.orig` backup.

3. Verify `"status": "ROLLED_BACK"` via `node bin/addon-host.js --status`.

## Troubleshooting

| Symptom / Error Code | Cause | Resolution |
| --- | --- | --- |
| `ERR_TARGET_LOCKED_APP_RUNNING` | Target desktop application still holds a file lock on `app.asar` | Quit all processes of the target desktop app and re-run the command |
| `ERR_ORIG_BUILD_MISMATCH` | Host app updated to a different build under the same version string | Run `node bin/addon-host.js --install --refresh-orig` to archive the prior `.orig` backup and re-patch |
| `ERR_LEGACY_DIRECT_PATCH_DETECTED` | Unmanaged direct patches exist in `app.asar` | Reinstall or restore the unmodified desktop host bundle, then run `node bin/addon-host.js --install` |
| `unapprovedTrustedAddons` non-empty in `--doctor` | A `trusted` plugin was registered or updated without a matching SHA-256 pin | Inspect the plugin bundle, then run `node bin/addon-host.js trust approve <pluginId>` |
| `ERR_TRUST_POLICY_READ_FAILED` | `trust-policy.json` is malformed or unreadable | Restore or repair `trust-policy.json` in the host data directory and re-run `--doctor` |
