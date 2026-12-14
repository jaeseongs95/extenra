# Getting Started with Extenra

**English** | [한국어](getting-started.ko.md) · [Documentation Index](guide.md)

In this tutorial, you will verify the Extenra CLI, scaffold a minimal modular `AddonManifest.v4` plugin with `@extenra/sdk`, validate and pack it, and verify it with the Extenra host validator.

## Prerequisites

- Windows, macOS, or Linux
- Node.js `>= 24.0.0`
- Git (if running from source)

## Step 1: Clone and install dependencies

```bash
git clone https://github.com/jaeseongs95/extenra.git
cd extenra
npm ci
```

Verify the CLI version:

```bash
node bin/addon-host.js --version
```

Expected output:

```text
6.0.0
```

## Step 2: Check host diagnostics (read-only)

Run `--doctor` to inspect the host state without modifying any files:

```bash
node bin/addon-host.js --doctor
```

The command outputs a JSON report containing `hostVersion`, `hostProfileId`, `host.status`, `addons`, `trustPolicy`, and `healthy`.

## Step 3: Scaffold a minimal modular `AddonManifest.v4` plugin

Use the bundled `@extenra/sdk` CLI to generate a starter plugin outside the Extenra repository:

```bash
node packages/sdk/bin/ag-addon.js init ./my-first-addon my-first-addon
```

This creates:

- `my-first-addon/addon-manifest.json` (`schemaVersion: 4`, `trustLevel: "restricted"`, `entry.rendererBundle`)
- `my-first-addon/src/index.js` (minimal renderer entrypoint using `AddonContextV3` and `require('./ui')`)
- `my-first-addon/src/ui.js` (modular UI helper)

## Step 4: Validate and pack the plugin

Run static manifest, path confinement, and cross-module script safety validation:

```bash
node packages/sdk/bin/ag-addon.js check ./my-first-addon
node packages/sdk/bin/ag-addon.js pack ./my-first-addon
```

Expected output (abbreviated):

```json
{
  "ok": true,
  "command": "pack",
  "pluginId": "my-first-addon",
  "rendererBundleSha256": "<64-char-hex-digest>",
  "rendererBundleFileCount": 2
}
```

The `my-first-addon/dist/` directory now contains `addon-manifest.json`, `src/index.js`, `src/ui.js`, and `SHA256SUMS.txt`.

## Step 5: Validate with the Extenra host CLI

Validate the packed manifest with Extenra's host validator:

```bash
node bin/addon-host.js --validate ./my-first-addon/dist/addon-manifest.json
```

Confirm `"ok": true` in the JSON output.

## Next Steps

- Follow [Installation and Operations](installation-and-operations.md) to install Extenra onto a desktop host and register plugins.
- Read [AddonManifest.v4 & `AddonContextV3` API Reference](API_V3.md) to build Tier 1/2/3 UIs and test with `createTestHost().mountPluginDir()`.
- Review [Security Model & Trust Boundaries](security-model.md) before requesting `trusted` capabilities.
