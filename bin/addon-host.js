#!/usr/bin/env node
'use strict';

/**
 * CLI Composition Root: wires segregated host ports (`HostLifecyclePort`, `AddonStorePort`,
 * optional `TrustPolicyPort`) and built-in Antigravity profiles (`antigravity-desktop`,
 * `antigravity-remote-web`) into the host-agnostic CLI factory (`src/cli/main.js`).
 */

const path = require('node:path');
const { HOST_SURFACES, CAPABILITIES, BOUNDED_READ_FAILURE_KINDS } = require('../src/core/domain-enums');
const { spawnSync } = require('node:child_process');
const { assertSupportedNodeVersion } = require('../src/core/node-version-guard');

// Lazy-load downstream host, CLI, adapter, and profile modules only AFTER assertSupportedNodeVersion()
// passes so Node < 24 always fails fast with ERR_UNSUPPORTED_NODE_VERSION before loading any host modules.
function loadFsSafety() {
  return require('../src/adapters/fs-safety');
}

function loadSafeJson() {
  return require('../src/runtime/shared/safe-json');
}

function isSafeExistingDirectory(dirPath) {
  const { isUnsafePlatformPath, hasUnsafeAncestorDirectory, lstatSafeNoFollow } = loadFsSafety();
  if (!dirPath || typeof dirPath !== 'string' || isUnsafePlatformPath(dirPath)) return false;
  try {
    if (hasUnsafeAncestorDirectory(dirPath)) return false;
    const st = lstatSafeNoFollow(dirPath);
    return Boolean(st && !st.isSymbolicLink() && st.isDirectory());
  } catch (_err) {
    return false;
  }
}
function loadHostProfilePort() {
  return require('../src/core/host-profile-port');
}

function loadRemoteWebProfile() {
  return require('../src/profiles/antigravity-remote-web').ANTIGRAVITY_REMOTE_WEB_PROFILE;
}

function loadDesktopProfile() {
  return require('../src/profiles/antigravity').ANTIGRAVITY_HOST_PROFILE;
}

function createRemoteWebHostLifecyclePort() {
  const { assertValidHostProfile } = loadHostProfilePort();
  const ANTIGRAVITY_REMOTE_WEB_PROFILE = loadRemoteWebProfile();
  return Object.freeze({
    validateProfile(profile) {
      return assertValidHostProfile(profile);
    },

    resolveContext(profile = ANTIGRAVITY_REMOTE_WEB_PROFILE, env = process.env, overrides = null) {
      const activeProfile = assertValidHostProfile(profile || ANTIGRAVITY_REMOTE_WEB_PROFILE);
      const basePaths = activeProfile.resolvePaths(env || process.env);
      const paths = overrides && typeof overrides === 'object' ? { ...basePaths, ...overrides } : basePaths;
      return Object.freeze({
        activeProfile,
        hostProfileId: activeProfile.id,
        paths,
      });
    },

    getHostStatus(ctx) {
      const { readFileBoundedNoFollowSync } = loadFsSafety();
      const { parseSafeJson } = loadSafeJson();
      const { activeProfile, paths } = ctx;
      const distDir = paths && paths.REMOTE_DIST_DIR ? paths.REMOTE_DIST_DIR : null;
      const manifestPath = distDir ? path.join(distDir, 'build-manifest.json') : null;
      let buildManifest = null;
      if (manifestPath) {
        const readRes = readFileBoundedNoFollowSync(manifestPath, {
          maxBytes: 1024 * 1024,
          encoding: 'utf8',
        });
        if (readRes.ok && typeof readRes.text === 'string') {
          try {
            const parsed = parseSafeJson(readRes.text);
            if (
              !parsed ||
              typeof parsed !== 'object' ||
              Array.isArray(parsed) ||
              typeof parsed.buildSha8 !== 'string' ||
              !parsed.buildSha8
            ) {
              buildManifest = { corrupt: true };
            } else {
              buildManifest = parsed;
            }
          } catch (_err) {
            buildManifest = { corrupt: true };
          }
        } else if (readRes.kind !== BOUNDED_READ_FAILURE_KINDS.ENOENT) {
          buildManifest = { corrupt: true };
        }
      }
      const manifestCorrupt = Boolean(buildManifest && buildManifest.corrupt);
      return {
        installed: Boolean(buildManifest && !manifestCorrupt && buildManifest.buildSha8),
        manifestCorrupt,
        mode: HOST_SURFACES.REMOTE_WEB,
        hostProfileId: activeProfile.id,
        compatibleHostProfiles: activeProfile.compatibleHostProfiles || [],
        supportedCapabilities: activeProfile.supportedCapabilities || [CAPABILITIES.RENDERER],
        allowedOrigins: activeProfile.allowedOrigins || [],
        remoteDistDir: distDir,
        buildSha8: buildManifest && !manifestCorrupt ? buildManifest.buildSha8 || null : null,
        bundleMode: buildManifest && !manifestCorrupt ? buildManifest.mode || null : null,
      };
    },

    diagnoseHost(ctx) {
      const status = this.getHostStatus(ctx);
      const { paths } = ctx;
      const addonsDirExists = Boolean(paths && paths.ADDONS_DIR && isSafeExistingDirectory(paths.ADDONS_DIR));
      const pluginsRootExists = Boolean(paths && paths.PLUGINS_ROOT_DIR && isSafeExistingDirectory(paths.PLUGINS_ROOT_DIR));
      const healthy = !status.manifestCorrupt && (addonsDirExists || pluginsRootExists || status.installed);
      return {
        healthy,
        manifestCorrupt: status.manifestCorrupt,
        mode: HOST_SURFACES.REMOTE_WEB,
        addonsDirExists,
        pluginsRootExists,
        remoteBundleBuilt: status.installed,
        remoteDistDir: status.remoteDistDir,
        buildSha8: status.buildSha8,
        allowedOrigins: status.allowedOrigins,
      };
    },

    installHost() {
      return {
        ok: false,
        reason: 'ERR_REMOTE_WEB_USES_BUILD_REMOTE',
        hint: 'Run "addon-host --build-remote" (or "npm run build:remote") to build the Remote Web Browser Extension & Userscript bundle.',
      };
    },

    upgradeHost() {
      return {
        ok: false,
        reason: 'ERR_REMOTE_WEB_USES_BUILD_REMOTE',
        hint: 'Run "addon-host --build-remote" (or "npm run build:remote") to rebuild the Remote Web bundle.',
      };
    },

    rollbackHost() {
      return {
        ok: false,
        reason: 'ERR_REMOTE_WEB_USES_BUILD_REMOTE',
        hint: 'Remote Web does not patch app.asar; remove the unpacked extension or Userscript from your browser to uninstall.',
      };
    },
  });
}

function runBuildRemoteCommand(rawArgs) {
  const forwardArgs = rawArgs.filter((arg) => arg !== '--build-remote');
  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'build-remote.js');
  const res = spawnSync(process.execPath, [scriptPath, ...forwardArgs], {
    stdio: 'inherit',
    shell: false,
    env: loadFsSafety().sanitizeChildSpawnEnv(process.env),
  });
  if (res.error) {
    throw res.error;
  }
  if (typeof res.status === 'number' && res.status !== 0) {
    process.exitCode = res.status;
  }
  return { ok: res.status === 0, exitCode: res.status };
}

function parseServeRemoteArgs(rawArgs) {
  const defaultPaths = loadRemoteWebProfile().resolvePaths(process.env);
  const opts = {
    distDir: defaultPaths.REMOTE_DIST_DIR,
    bindHost: '0.0.0.0',
    advertiseHost: null,
    port: 0,
    ttlSec: 300,
    once: false,
    json: false,
  };
  for (let i = 0; i < rawArgs.length; i += 1) {
    const a = rawArgs[i];
    if (a === '--out-dir' && rawArgs[i + 1]) opts.distDir = path.resolve(rawArgs[++i]);
    else if (a === '--bind' && rawArgs[i + 1]) opts.bindHost = rawArgs[++i];
    else if (a === '--host' && rawArgs[i + 1]) opts.advertiseHost = rawArgs[++i];
    else if (a === '--port' && rawArgs[i + 1]) opts.port = Number(rawArgs[++i]) || 0;
    else if (a === '--ttl' && rawArgs[i + 1]) opts.ttlSec = Number(rawArgs[++i]) || 300;
    else if (a === '--once') opts.once = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

async function runServeRemoteCommand(rawArgs) {
  const { startRemoteLanServer } = require('../src/adapters/remote-web/remote-lan-server');
  const opts = parseServeRemoteArgs(rawArgs);
  const handle = await startRemoteLanServer({
    distDir: opts.distDir,
    bindHost: opts.bindHost,
    advertiseHost: opts.advertiseHost,
    port: opts.port,
    ttlSec: opts.ttlSec,
    once: opts.once,
    onDownload(info) {
      if (!opts.json) {
        process.stdout.write(
          `[serve-remote] Userscript downloaded (#${info.count}) from ${info.remoteAddress || 'client'}\n`
        );
      }
    },
    onClose(info) {
      if (!opts.json) {
        process.stdout.write(
          `[serve-remote] Server stopped (${info.reason}, downloads=${info.downloadCount}).\n`
        );
      }
    },
  });

  if (opts.json) {
    process.stdout.write(
      JSON.stringify({
        ok: true,
        installUrl: handle.installUrl,
        userscriptUrl: handle.userscriptUrl,
        metaUrl: handle.metaUrl,
        port: handle.port,
        ttlSec: handle.ttlSec,
        once: handle.once,
        buildSha8: handle.buildSha8,
        addonCount: handle.addonCount,
      }) + '\n'
    );
  } else {
    process.stdout.write(
      [
        '',
        'Remote Web Userscript LAN Delivery (ephemeral, 128-bit random token)',
        `  Direct Userscript URL : ${handle.userscriptUrl}`,
        `  Mobile Landing Page   : ${handle.installUrl}`,
        `  Auto-shutdown         : ${handle.ttlSec}s${handle.once ? ' (or after first download)' : ''} | Ctrl+C to stop`,
        '',
        handle.qrAscii,
        '',
      ].join('\n')
    );
  }

  return new Promise((resolve) => {
    let poll = null;
    const onSig = () => {
      if (poll) clearInterval(poll);
      process.removeListener('SIGINT', onSig);
      process.removeListener('SIGTERM', onSig);
      handle.close('signal').then(resolve);
    };
    process.once('SIGINT', onSig);
    process.once('SIGTERM', onSig);
    poll = setInterval(() => {
      if (handle.isClosed()) {
        clearInterval(poll);
        process.removeListener('SIGINT', onSig);
        process.removeListener('SIGTERM', onSig);
        resolve({ ok: true, downloads: handle.getDownloadCount() });
      }
    }, 200);
    if (typeof poll.unref === 'function') poll.unref();
  });
}

/**
 * Main entry point for the Extenra host CLI (`addon-host` / `extenra`).
 *
 * @param {string[]} [argv=process.argv.slice(2)]
 * @param {{ nodeVersion?: string }} [options]
 * @returns {Promise<unknown>}
 */
async function main(argv = process.argv.slice(2), options = {}) {
  assertSupportedNodeVersion(options.nodeVersion);
  const args = Array.isArray(argv) ? argv.slice() : [];

  if (args.includes('--build-remote') || args.includes('--build-addon-userscript')) {
    return runBuildRemoteCommand(args);
  }
  if (args.includes('--serve-remote')) {
    return runServeRemoteCommand(args);
  }

  let selectedProfileAlias = null;
  const profIdx = args.indexOf('--profile');
  if (profIdx !== -1) {
    const candidate = args[profIdx + 1];
    if (
      candidate === HOST_SURFACES.REMOTE_WEB ||
      candidate === 'antigravity-remote-web' ||
      candidate === HOST_SURFACES.DESKTOP ||
      candidate === 'antigravity-desktop'
    ) {
      selectedProfileAlias = candidate;
      args.splice(profIdx, 2);
    }
  }

  const isRemoteWeb =
    selectedProfileAlias === HOST_SURFACES.REMOTE_WEB || selectedProfileAlias === 'antigravity-remote-web';

  const { createCliApp } = require('../src/cli/main');
  const { createElectronHostLifecyclePort } = require('../src/adapters/electron/electron-host-lifecycle-port');
  const { createElectronAddonStorePort } = require('../src/adapters/electron/electron-addon-store-port');
  const { createElectronTrustPolicyPort } = require('../src/adapters/electron/trust-policy-store');

  const cliApp = createCliApp({
    hostLifecycle: isRemoteWeb ? createRemoteWebHostLifecyclePort() : createElectronHostLifecyclePort(),
    addonStore: createElectronAddonStorePort(),
    trustPolicy: createElectronTrustPolicyPort(),
    defaultProfile: isRemoteWeb ? loadRemoteWebProfile() : loadDesktopProfile(),
  });

  const isHelp = args.includes('--help') || args.includes('-h');
  const result = await cliApp.runCli(args);
  if (isHelp) {
    process.stdout.write(
      [
        '  --build-remote [options]               Build/verify universal Remote Web Userscript, host library & extension bundle',
        '  --build-addon-userscript --manifest <f> Build standalone public HTTPS @require <pluginId>.user.js + .meta.js for an addon',
        '  --serve-remote [--once] [--ttl 300]    Optional same-Wi-Fi LAN QR helper for local one-time .user.js copy',
        '  --profile remote-web|desktop|<path>    Built-in profile alias or custom HostProfile module',
      ].join('\n') + '\n'
    );
  }
  return result;
}

if (require.main === module) {
  main().catch((err) => {
    const codePrefix = err && typeof err.code === 'string' && err.code ? `${err.code}: ` : '';
    const msg = err && err.message ? err.message : String(err);
    process.stderr.write(`${codePrefix}${msg}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  createRemoteWebHostLifecyclePort,
  main,
};
