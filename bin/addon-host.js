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
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false;
    throw err;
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

const VALUE_TAKING_CLI_FLAGS = new Set([
  '--profile',
  '--out-dir',
  '--bind',
  '--port',
  '--ttl',
  '--validate',
  '--register',
  '--unregister',
  '--install-github',
  '--ref',
  '--plugin',
  '--pubkey',
  '--plugin-ids',
  '--parent-pid',
  '--wait-timeout',
  '--prev-bundle-sha',
  '--ack-file',
  '--manifest',
]);

const SERVE_REMOTE_VALUE_FLAGS = new Set([
  ...VALUE_TAKING_CLI_FLAGS,
  '--host',
]);

const BUILTIN_PROFILE_ALIASES = new Set([
  HOST_SURFACES.REMOTE_WEB,
  'antigravity-remote-web',
  HOST_SURFACES.DESKTOP,
  'antigravity-desktop',
]);

function makeInvalidCliOptionError(message) {
  const err = new Error(message);
  err.code = 'ERR_INVALID_CLI_OPTION';
  return err;
}

function findFlagIndexBeforeDoubleDash(args, targetFlags, options = {}) {
  const targets = new Set(targetFlags);
  const valueFlags = options && options.includeServeRemoteHostFlag ? SERVE_REMOTE_VALUE_FLAGS : VALUE_TAKING_CLI_FLAGS;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') return -1;
    if (targets.has(a)) return i;
    if (valueFlags.has(a)) {
      i += 1;
    }
  }
  return -1;
}

function runBuildRemoteCommand(rawArgs) {
  const forwardArgs = [];
  let seenDoubleDash = false;
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (!seenDoubleDash && arg === '--') {
      seenDoubleDash = true;
      forwardArgs.push(arg);
      continue;
    }
    if (!seenDoubleDash && arg === '--build-remote') {
      continue;
    }
    forwardArgs.push(arg);
  }
  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'build-remote.js');
  const res = spawnSync(process.execPath, [scriptPath, ...forwardArgs], {
    stdio: 'inherit',
    shell: false,
    env: loadFsSafety().sanitizeChildSpawnEnv(process.env),
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    process.exitCode = typeof res.status === 'number' && res.status !== 0 ? res.status : 1;
  }
  return { ok: res.status === 0, exitCode: res.status, signal: res.signal || null };
}

function requireServeRemoteFlagValue(args, idx, flag) {
  if (idx + 1 >= args.length) {
    throw makeInvalidCliOptionError(`Missing value for ${flag}`);
  }
  const val = args[idx + 1];
  if (typeof val !== 'string' || !val || val.startsWith('-')) {
    throw makeInvalidCliOptionError(`Invalid value for ${flag}: ${String(val)}`);
  }
  return val;
}

function parseStrictServeRemoteInt(rawVal, flag, min, max) {
  if (!/^\d+$/.test(rawVal)) {
    throw makeInvalidCliOptionError(`Invalid integer for ${flag}: ${rawVal}`);
  }
  const num = Number.parseInt(rawVal, 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw makeInvalidCliOptionError(`Out-of-range value for ${flag} (${min}..${max}): ${rawVal}`);
  }
  return num;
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
  const seenFlags = new Set();
  const markFlag = (flag) => {
    if (seenFlags.has(flag)) {
      throw makeInvalidCliOptionError(`Duplicate option for --serve-remote: ${flag}`);
    }
    seenFlags.add(flag);
  };
  for (let i = 0; i < rawArgs.length; i += 1) {
    const a = rawArgs[i];
    if (a === '--') {
      if (i + 1 < rawArgs.length) {
        throw makeInvalidCliOptionError(`Unexpected positional argument for --serve-remote: ${rawArgs[i + 1]}`);
      }
      break;
    }
    if (a === '--serve-remote') {
      markFlag(a);
    } else if (a === '--out-dir') {
      markFlag(a);
      opts.distDir = path.resolve(requireServeRemoteFlagValue(rawArgs, i, a));
      i += 1;
    } else if (a === '--bind') {
      markFlag(a);
      opts.bindHost = requireServeRemoteFlagValue(rawArgs, i, a);
      i += 1;
    } else if (a === '--host') {
      markFlag(a);
      opts.advertiseHost = requireServeRemoteFlagValue(rawArgs, i, a);
      i += 1;
    } else if (a === '--port') {
      markFlag(a);
      opts.port = parseStrictServeRemoteInt(requireServeRemoteFlagValue(rawArgs, i, a), a, 0, 65535);
      i += 1;
    } else if (a === '--ttl') {
      markFlag(a);
      opts.ttlSec = parseStrictServeRemoteInt(requireServeRemoteFlagValue(rawArgs, i, a), a, 5, 3600);
      i += 1;
    } else if (a === '--once') {
      markFlag(a);
      opts.once = true;
    } else if (a === '--json') {
      markFlag(a);
      opts.json = true;
    } else {
      throw makeInvalidCliOptionError(`Unknown or invalid option for --serve-remote: ${String(a)}`);
    }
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

  return new Promise((resolve, reject) => {
    let poll = null;
    const onSig = () => {
      if (poll) clearInterval(poll);
      process.removeListener('SIGINT', onSig);
      process.removeListener('SIGTERM', onSig);
      Promise.resolve()
        .then(() => handle.close('signal'))
        .then(resolve, reject);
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

const HOST_EXTRA_HELP_LINES = Object.freeze([
  '  --build-remote [options]               Build/verify universal Remote Web Userscript, host library & extension bundle',
  '  --build-addon-userscript --manifest <f> Build standalone public HTTPS @require <pluginId>.user.js + .meta.js for an addon',
  '  --serve-remote [--once] [--ttl 300]    Optional same-Wi-Fi LAN QR helper for local one-time .user.js copy',
  '  --profile remote-web|desktop|<path>    Built-in profile alias or custom HostProfile module',
]);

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

  const hasServeRemote = findFlagIndexBeforeDoubleDash(args, ['--serve-remote'], { includeServeRemoteHostFlag: true }) !== -1;
  if (findFlagIndexBeforeDoubleDash(args, ['--build-remote', '--build-addon-userscript']) !== -1) {
    return runBuildRemoteCommand(args);
  }
  if (hasServeRemote) {
    return runServeRemoteCommand(args);
  }

  let selectedProfileAlias = null;
  const profIdx = findFlagIndexBeforeDoubleDash(args, ['--profile']);
  if (profIdx !== -1) {
    const candidate = args[profIdx + 1];
    if (BUILTIN_PROFILE_ALIASES.has(candidate)) {
      selectedProfileAlias = candidate;
      args.splice(profIdx, 2);
      if (findFlagIndexBeforeDoubleDash(args, ['--profile']) !== -1) {
        throw makeInvalidCliOptionError('Duplicate --profile option');
      }
    } else if (findFlagIndexBeforeDoubleDash(args.slice(profIdx + 2), ['--profile']) !== -1) {
      throw makeInvalidCliOptionError('Duplicate --profile option');
    }
  }

  const redactCliText = (text) => require('../src/core/text-redactor').redactSensitiveText(String(text || ''));
  const hasVersion = findFlagIndexBeforeDoubleDash(args, ['--version', '-v']) !== -1;
  const hasHelp = findFlagIndexBeforeDoubleDash(args, ['--help', '-h']) !== -1;
  const hasCustomProfile = findFlagIndexBeforeDoubleDash(args, ['--profile']) !== -1;
  if (hasVersion && !hasHelp && !hasCustomProfile) {
    if (args.length !== 1 || (args[0] !== '--version' && args[0] !== '-v')) {
      throw makeInvalidCliOptionError(`Unknown, duplicate, or invalid option: ${redactCliText(args.join(' '))}`);
    }
    const hostVersion = require('../package.json').version;
    process.stdout.write(hostVersion + '\n');
    return { ok: true, version: hostVersion };
  }
  if (hasHelp && !hasVersion && !hasCustomProfile) {
    if (args.length !== 1 || (args[0] !== '--help' && args[0] !== '-h')) {
      throw makeInvalidCliOptionError(`Unknown, duplicate, or invalid option: ${redactCliText(args.join(' '))}`);
    }
    const { getCliHelpText } = require('../src/cli/main');
    const hostVersion = require('../package.json').version;
    const text = `${getCliHelpText(hostVersion)}\n${HOST_EXTRA_HELP_LINES.join('\n')}`;
    process.stdout.write(text + '\n');
    return { ok: true, help: text };
  }

  const isRemoteWeb =
    selectedProfileAlias === HOST_SURFACES.REMOTE_WEB || selectedProfileAlias === 'antigravity-remote-web';

  const { createCliApp } = require('../src/cli/main');
  const { createElectronAddonStorePort } = require('../src/adapters/electron/electron-addon-store-port');
  const { createElectronTrustPolicyPort } = require('../src/adapters/electron/trust-policy-store');

  let cachedDesktopLifecyclePort = null;
  const getDesktopLifecyclePort = () => {
    if (!cachedDesktopLifecyclePort) {
      cachedDesktopLifecyclePort = require('../src/adapters/electron/electron-host-lifecycle-port').createElectronHostLifecyclePort();
    }
    return cachedDesktopLifecyclePort;
  };
  const lazyDesktopLifecyclePort = isRemoteWeb
    ? null
    : Object.freeze({
        validateProfile: (profile) =>
          require('../src/adapters/electron/electron-host-profile-port').assertValidElectronHostProfile(profile),
        resolveContext: (profile, env, overrides) => getDesktopLifecyclePort().resolveContext(profile, env, overrides),
        getHostStatus: (ctx) => getDesktopLifecyclePort().getHostStatus(ctx),
        diagnoseHost: (ctx) => getDesktopLifecyclePort().diagnoseHost(ctx),
        installHost: (ctx, opts) => getDesktopLifecyclePort().installHost(ctx, opts),
        upgradeHost: (ctx, opts) => getDesktopLifecyclePort().upgradeHost(ctx, opts),
        rollbackHost: (ctx, opts) => getDesktopLifecyclePort().rollbackHost(ctx, opts),
        reconcileHost: (ctx, opts) => getDesktopLifecyclePort().reconcileHost(ctx, opts),
        updateHost: (ctx, opts) => getDesktopLifecyclePort().updateHost(ctx, opts),
        launchHost: (ctx, opts) => getDesktopLifecyclePort().launchHost(ctx, opts),
      });

  const cliApp = createCliApp({
    hostLifecycle: isRemoteWeb ? createRemoteWebHostLifecyclePort() : lazyDesktopLifecyclePort,
    addonStore: createElectronAddonStorePort(),
    trustPolicy: createElectronTrustPolicyPort(),
    defaultProfile: isRemoteWeb ? loadRemoteWebProfile() : loadDesktopProfile(),
  });

  const result = await cliApp.runCli(args);
  if (hasHelp) {
    const extraHelp = HOST_EXTRA_HELP_LINES.join('\n');
    process.stdout.write(extraHelp + '\n');
    if (result && typeof result === 'object' && typeof result.help === 'string') {
      return { ...result, help: `${result.help}\n${extraHelp}` };
    }
  }
  return result;
}

if (require.main === module) {
  main().catch((err) => {
    const codePrefix = err && typeof err.code === 'string' && err.code ? `${err.code}: ` : '';
    const rawMsg = err && err.message ? err.message : String(err);
    const { redactSensitiveText } = require('../src/core/text-redactor');
    const safeMsg = redactSensitiveText(`${codePrefix}${rawMsg}`);
    process.stderr.write(`${safeMsg}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  createRemoteWebHostLifecyclePort,
  main,
};
