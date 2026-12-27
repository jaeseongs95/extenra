'use strict';

const { parseSafeJson } = require('../runtime/shared/safe-json');
const { CORE_ERROR_CODES, UPDATE_TARGETS, BOUNDED_READ_FAILURE_KINDS } = require('../core/domain-enums');
const { redactSensitiveText } = require('../core/text-redactor');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
  readFileBoundedNoFollowSync,
} = require('../runtime/main/fs-safety');

/**
 * Zero-Daemon Host-Agnostic CLI Factory (SOLID: SRP / OCP / LSP / ISP / DIP — v2.0.0).
 *
 * Depends exclusively on `src/core/host-ports` and segregated host-neutral ports:
 *   - `hostLifecycle` (HostLifecyclePort — 6 required methods, TC-014 preserved)
 *   - `addonStore`    (AddonStorePort    — 4 required methods, TC-014 preserved)
 *   - `trustPolicy`   (optional TrustPolicyPort — explicit SHA-256 trust pinning)
 *
 * Treats `ctx` returned by `hostLifecycle.resolveContext()` as an opaque host context
 * (resolving it at most once per CLI invocation) and contains ZERO file writes, file locks,
 * archive/runtime fields, or vendor literals (`TC-001c`).
 */

const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../../package.json');
const {
  assertHostLifecyclePort,
  assertAddonStorePort,
  assertTrustPolicyPort,
} = require('../core/host-ports');

function getProfileIdFromContext(ctx, fallbackProfile) {
  if (ctx && typeof ctx.hostProfileId === 'string' && ctx.hostProfileId) {
    return ctx.hostProfileId;
  }
  if (ctx && ctx.activeProfile && typeof ctx.activeProfile.id === 'string' && ctx.activeProfile.id) {
    return ctx.activeProfile.id;
  }
  return fallbackProfile && typeof fallbackProfile.id === 'string' ? fallbackProfile.id : 'unknown';
}

/**
 * Builds the CLI help text for the given host version.
 *
 * @param {string} [hostVersion]
 * @returns {string}
 */
function getCliHelpText(hostVersion = pkg.version) {
  return [
    `Extenra v${hostVersion}`,
    '',
    'Usage: extenra [options] <command>  (alias: addon-host)',
    '',
    'Commands:',
    '  --status                               Read-only JSON status report',
    '  --doctor                               Read-only conflict & host integrity diagnostics',
    '  --validate <manifest.json>             Validate an AddonManifest.v4 file',
    '  --register <manifest.json>             Validate & atomically register a manifest',
    '  --unregister <pluginId>                Unregister a plugin manifest',
    '  --install-github <url> [--ref <ref>]   Install & register an Extenra-compatible plugin from GitHub',
    '  update check [--host | --plugins]      Check verified host & plugin updates against trusted sources',
    '  update host [--ref <tag>]              Stage verified host runtime update to latest/tag release',
    '  update plugin <pluginId> [--ref <tag>] Update a bound plugin from its verified release',
    '  update bind <pluginId> <githubUrl>     Bind a plugin to a trusted GitHub repository source',
    '  trust-source list                      Inspect trusted-sources.json allowlist & auto-update settings',
    '  trust-source add-owner <owner>         Add a trusted GitHub owner/org',
    '  trust-source remove-owner <owner>      Remove a trusted GitHub owner/org',
    '  trust-source add-repo <owner/repo> [--pubkey <pemFile>] [--require-sig] [--plugin-ids <a,b>]',
    '  trust-source remove-repo <owner/repo>  Remove a trusted GitHub repository entry',
    '  --install [--refresh-orig]             Install single shared host bootstrap hook',
    '  --upgrade [--refresh-orig]             Upgrade host bootstrap from prior version',
    '  --reconcile [--handoff] [--relaunch]   Idempotently restore host after native app auto-update',
    '  --launch                               Reconcile while closed, then launch target host app',
    '  --rollback [--force]                   Restore original host bundle byte-identically',
    '  trust approve <pluginId>               Pin plugin SHA-256 digests in host trust policy',
    '  trust revoke <pluginId>                Revoke plugin trust approval',
    '  trust list                             List approved plugin SHA-256 trust pins',
    '  --version, -v                          Print version',
    '  --help, -h                             Print this help',
    '',
    'Options:',
    '  --profile <path-to-profile.js>         Use a custom HostProfile module',
  ].join('\n');
}

/**
 * @typedef {object} CliApp
 * @property {(profilePath: string) => Record<string, unknown>} loadHostProfileFromFile
 * @property {(overrides?: Record<string, unknown> | null, profile?: Record<string, unknown>) => Record<string, unknown>} resolveContext
 * @property {(overrides?: Record<string, unknown> | null, profile?: Record<string, unknown>) => Record<string, unknown>} buildStatusReport
 * @property {(overrides?: Record<string, unknown> | null, profile?: Record<string, unknown>) => Record<string, unknown>} buildDoctorReport
 * @property {(manifestFilePath: string, overrides?: Record<string, unknown> | null, profile?: Record<string, unknown>) => Record<string, unknown>} validateAddonManifestFile
 * @property {(manifestFilePath: string, overrides?: Record<string, unknown> | null, profile?: Record<string, unknown>) => Record<string, unknown>} registerAddonManifestFile
 * @property {(pluginId: string, overrides?: Record<string, unknown> | null, profile?: Record<string, unknown>) => Record<string, unknown>} unregisterAddonManifest
 * @property {() => string} getHelpText
 * @property {(argv?: string[], overrides?: Record<string, unknown> | null, profile?: Record<string, unknown>) => Promise<Record<string, unknown>>} runCli
 */

/**
 * Creates a host-agnostic CLI controller bound to segregated lifecycle, addon-store, and optional trust-policy ports.
 *
 * @param {{ hostLifecycle: import('../core/host-ports').HostLifecyclePort, addonStore: import('../core/host-ports').AddonStorePort, trustPolicy?: object | null, defaultProfile: Record<string, unknown>, hostVersion?: string }} deps
 * @returns {CliApp}
 */
function createCliApp({
  hostLifecycle,
  addonStore,
  trustPolicy = null,
  defaultProfile,
  hostVersion = pkg.version,
} = {}) {
  const lifecycle = assertHostLifecyclePort(hostLifecycle);
  const store = assertAddonStorePort(addonStore);
  const trust = trustPolicy ? assertTrustPolicyPort(trustPolicy) : null;
  const baseProfile = lifecycle.validateProfile(defaultProfile);

  function loadHostProfileFromFile(profilePath) {
    if (!profilePath || typeof profilePath !== 'string' || isUnsafePlatformPath(profilePath)) {
      throw new Error('ERR_PROFILE_UNSAFE_PATH');
    }
    const abs = path.resolve(profilePath);
    if (hasUnsafeAncestorDirectory(abs)) {
      throw new Error(`ERR_PROFILE_SYMLINK_FORBIDDEN:${abs}`);
    }
    const st = lstatSafeNoFollow(abs, fs, { bigint: true });
    if (!st) {
      throw new Error(`ERR_PROFILE_NOT_FOUND:${abs}`);
    }
    if (st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) {
      throw new Error(`ERR_PROFILE_SYMLINK_FORBIDDEN:${abs}`);
    }
    const mod = require(abs);
    const candidate = (mod && (mod.HOST_PROFILE || mod.default)) || mod;
    return lifecycle.validateProfile(candidate);
  }

  function resolveContext(overrides = null, profile = baseProfile) {
    return lifecycle.resolveContext(profile || baseProfile, process.env, overrides);
  }

  function buildStatusReportFromCtx(ctx, fallbackProfile = baseProfile) {
    const hostStatus = lifecycle.getHostStatus(ctx);
    const plan = store.planAddons(ctx, { checkFilesExist: true, hostVersion });
    const trustSummary = trust ? trust.listApproved(ctx) : null;
    return {
      hostVersion,
      hostProfileId: getProfileIdFromContext(ctx, fallbackProfile),
      hostInstalled: Boolean(hostStatus && hostStatus.installed),
      hostStatus,
      activeAddons: plan.active.map((a) => ({
        pluginId: a.pluginId,
        version: a.manifest.version,
        loadOrder: a.loadOrder,
        trustLevel: a.trustLevel,
        requiresTrustApproval: Boolean(a.requiresTrustApproval),
        capabilities: a.manifest.capabilities,
      })),
      disabledAddons: plan.disabled,
      rejectedAddons: plan.rejected,
      slots: plan.slots,
      approvedTrustPins: trustSummary && trustSummary.ok ? trustSummary.approved : undefined,
    };
  }

  function buildDoctorReportFromCtx(ctx, fallbackProfile = baseProfile) {
    const hostDiag = lifecycle.diagnoseHost(ctx);
    const plan = store.planAddons(ctx, { checkFilesExist: true, hostVersion });
    const trustSummary = trust ? trust.listApproved(ctx) : null;
    const trustPolicyOk = trust ? Boolean(trustSummary && trustSummary.ok) : true;
    const approvedIds = new Set(
      trustPolicyOk && trustSummary && Array.isArray(trustSummary.approved)
        ? trustSummary.approved.map((r) => r && r.pluginId).filter(Boolean)
        : []
    );
    const unapprovedTrustedAddons = trust
      ? plan.active
          .filter((a) => Boolean(a && a.requiresTrustApproval) && !approvedIds.has(a.pluginId))
          .map((a) => a.pluginId)
      : [];
    return {
      hostVersion,
      hostProfileId: getProfileIdFromContext(ctx, fallbackProfile),
      host: hostDiag,
      addons: {
        activeCount: plan.active.length,
        disabledCount: plan.disabled.length,
        rejectedCount: plan.rejected.length,
        rejected: plan.rejected,
      },
      ...(trust
        ? {
            trustPolicy: {
              ok: trustPolicyOk,
              reason: (trustSummary && trustSummary.reason) || null,
              error: (trustSummary && trustSummary.error) || null,
              approvedCount: approvedIds.size,
              unapprovedTrustedAddons,
            },
          }
        : {}),
      healthy:
        Boolean(hostDiag && hostDiag.healthy) &&
        plan.rejected.length === 0 &&
        trustPolicyOk &&
        unapprovedTrustedAddons.length === 0,
    };
  }

  function readManifestFile(manifestFilePath) {
    if (!manifestFilePath || typeof manifestFilePath !== 'string' || manifestFilePath.startsWith('-')) {
      return { ok: false, reason: 'ERR_MANIFEST_FILE_NOT_FOUND' };
    }
    if (isUnsafePlatformPath(manifestFilePath)) {
      return { ok: false, reason: 'ERR_MANIFEST_UNSAFE_PATH' };
    }
    const abs = path.resolve(manifestFilePath);
    if (hasUnsafeAncestorDirectory(abs)) {
      return { ok: false, reason: 'ERR_MANIFEST_SYMLINK_FORBIDDEN' };
    }
    const readRes = readFileBoundedNoFollowSync(abs, { maxBytes: 1024 * 1024, encoding: 'utf8' });
    if (!readRes.ok) {
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
        return { ok: false, reason: 'ERR_MANIFEST_FILE_NOT_FOUND' };
      }
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK) {
        return { ok: false, reason: 'ERR_MANIFEST_HARDLINK_FORBIDDEN' };
      }
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK || readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR) {
        return { ok: false, reason: 'ERR_MANIFEST_SYMLINK_FORBIDDEN' };
      }
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) {
        return { ok: false, reason: 'ERR_MANIFEST_FILE_TOO_LARGE' };
      }
      return { ok: false, reason: 'ERR_MANIFEST_READ_FAILED' };
    }
    try {
      return { ok: true, manifest: parseSafeJson(readRes.text) };
    } catch (_err) {
      return { ok: false, reason: 'ERR_MANIFEST_INVALID_JSON' };
    }
  }

  function validateAddonManifestFileFromCtx(ctx, manifestFilePath) {
    const read = readManifestFile(manifestFilePath);
    if (!read.ok) return read;
    return store.validateManifest(ctx, read.manifest, { checkFilesExist: false, hostVersion });
  }

  function registerAddonManifestFileFromCtx(ctx, manifestFilePath) {
    const read = readManifestFile(manifestFilePath);
    if (!read.ok) return read;
    return store.registerManifest(ctx, read.manifest, { hostVersion });
  }

  function unregisterAddonManifestFromCtx(ctx, pluginId) {
    if (!pluginId || String(pluginId).startsWith('-')) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
    }
    return store.unregisterManifest(ctx, pluginId, { hostVersion });
  }

  function buildStatusReport(overrides = null, profile = baseProfile) {
    const ctx = resolveContext(overrides, profile);
    return buildStatusReportFromCtx(ctx, profile);
  }

  function buildDoctorReport(overrides = null, profile = baseProfile) {
    const ctx = resolveContext(overrides, profile);
    return buildDoctorReportFromCtx(ctx, profile);
  }

  function validateAddonManifestFile(manifestFilePath, overrides = null, profile = baseProfile) {
    const ctx = resolveContext(overrides, profile);
    return validateAddonManifestFileFromCtx(ctx, manifestFilePath);
  }

  function registerAddonManifestFile(manifestFilePath, overrides = null, profile = baseProfile) {
    const ctx = resolveContext(overrides, profile);
    return registerAddonManifestFileFromCtx(ctx, manifestFilePath);
  }

  function unregisterAddonManifest(pluginId, overrides = null, profile = baseProfile) {
    const ctx = resolveContext(overrides, profile);
    return unregisterAddonManifestFromCtx(ctx, pluginId);
  }

  function getHelpText() {
    return getCliHelpText(hostVersion);
  }

  function emitCliJson(out, checkOk = true) {
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    if (checkOk && (!out || !out.ok)) process.exitCode = 1;
    return out;
  }

  const CLI_VALUE_FLAGS = new Set([
    '--profile',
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
  ]);

  function findCliFlagIndex(args, flag) {
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i];
      if (tok === '--') return -1;
      if (tok === flag) return i;
      if (CLI_VALUE_FLAGS.has(tok)) {
        i += 1;
      }
    }
    return -1;
  }

  function hasCliFlag(args, flag) {
    return findCliFlagIndex(args, flag) !== -1;
  }

  function readCliFlagVal(args, flag) {
    const idx = findCliFlagIndex(args, flag);
    if (idx === -1) return null;
    const val = args[idx + 1];
    if (!val || val.startsWith('-')) {
      throw new Error(`ERR_INVALID_CLI_OPTION:missing value for ${flag}`);
    }
    return val;
  }

  function validateCliAllowedArgs(args, allowedFlags, allowedPositionals = 0, startIndex = 0) {
    const seenFlags = new Set();
    const positionals = [];
    let afterDoubleDash = false;
    for (let i = startIndex; i < args.length; i += 1) {
      const tok = args[i];
      if (!afterDoubleDash && tok === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && typeof tok === 'string' && tok.startsWith('-')) {
        if (!allowedFlags.has(tok)) {
          throw new Error(`ERR_INVALID_CLI_OPTION:${tok}`);
        }
        if (seenFlags.has(tok)) {
          throw new Error(`ERR_INVALID_CLI_OPTION:duplicate flag ${tok}`);
        }
        seenFlags.add(tok);
        if (CLI_VALUE_FLAGS.has(tok)) {
          const val = args[i + 1];
          if (!val || val.startsWith('-')) {
            throw new Error(`ERR_INVALID_CLI_OPTION:missing value for ${tok}`);
          }
          i += 1;
        }
      } else {
        positionals.push(tok);
        if (positionals.length > allowedPositionals) {
          throw new Error(`ERR_INVALID_CLI_OPTION:unexpected argument ${String(tok)}`);
        }
      }
    }
    return positionals;
  }

  function parseStrictPositiveIntFlag(raw, flagName, { min = 1, max = 2147483647 } = {}) {
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
      throw new Error(`ERR_INVALID_CLI_OPTION:invalid integer for ${flagName}`);
    }
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max) {
      throw new Error(`ERR_INVALID_CLI_OPTION:out of range integer for ${flagName}`);
    }
    return n;
  }

  function resolveUpdateTarget(args) {
    if (hasCliFlag(args, '--host')) return UPDATE_TARGETS.HOST;
    if (hasCliFlag(args, '--plugins')) return UPDATE_TARGETS.PLUGINS;
    return UPDATE_TARGETS.ALL;
  }

  async function executeUpdatePluginOrBind(ctx, sub, positionals, refVal, allowDowngrade) {
    if (sub === 'plugin') {
      const pluginId = positionals[0];
      if (!pluginId || pluginId.startsWith('-')) return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
      if (typeof store.updatePlugin !== 'function') return { ok: false, reason: 'ERR_PLUGIN_UPDATE_UNSUPPORTED' };
      return store.updatePlugin(ctx, pluginId, { ref: refVal, allowDowngrade, hostVersion });
    }
    const pluginId = positionals[0];
    const repoUrl = positionals[1];
    if (!pluginId || !repoUrl || pluginId.startsWith('-') || repoUrl.startsWith('-')) return { ok: false, reason: 'ERR_INVALID_PAYLOAD' };
    if (typeof store.bindPluginSource !== 'function') return { ok: false, reason: 'ERR_UPDATE_BIND_UNSUPPORTED' };
    return store.bindPluginSource(ctx, pluginId, repoUrl, { hostVersion });
  }

  async function executeUpdateSubcommand(ctx, args) {
    const sub = args[1];
    if (sub === 'check') {
      validateCliAllowedArgs(args, new Set(['--host', '--plugins', '--plugin']), 0, 2);
      if (hasCliFlag(args, '--host') && hasCliFlag(args, '--plugins')) {
        throw new Error('ERR_INVALID_CLI_OPTION:conflicting --host and --plugins');
      }
      if (hasCliFlag(args, '--host') && hasCliFlag(args, '--plugin')) {
        throw new Error('ERR_INVALID_CLI_OPTION:conflicting --host and --plugin');
      }
      if (typeof store.checkUpdates !== 'function') return { ok: false, reason: 'ERR_UPDATE_CHECK_UNSUPPORTED' };
      return store.checkUpdates(ctx, { hostVersion, target: resolveUpdateTarget(args), pluginId: readCliFlagVal(args, '--plugin') });
    }
    if (sub === 'host') {
      validateCliAllowedArgs(args, new Set(['--ref', '--allow-downgrade']), 0, 2);
      if (typeof lifecycle.updateHost !== 'function') return { ok: false, reason: 'ERR_HOST_UPDATE_UNSUPPORTED' };
      return lifecycle.updateHost(ctx, {
        ref: readCliFlagVal(args, '--ref'),
        allowDowngrade: hasCliFlag(args, '--allow-downgrade'),
        hostVersion,
      });
    }
    if (sub === 'plugin') {
      const positionals = validateCliAllowedArgs(args, new Set(['--ref', '--allow-downgrade']), 1, 2);
      return executeUpdatePluginOrBind(
        ctx,
        sub,
        positionals,
        readCliFlagVal(args, '--ref'),
        hasCliFlag(args, '--allow-downgrade')
      );
    }
    if (sub === 'bind') {
      const positionals = validateCliAllowedArgs(args, new Set([]), 2, 2);
      return executeUpdatePluginOrBind(ctx, sub, positionals, null, false);
    }
    throw new Error(`Unsupported update subcommand: ${String(sub || '')}`);
  }

  function readBoundedPubkeyPem(pubkeyPath) {
    if (isUnsafePlatformPath(pubkeyPath)) {
      throw new Error('ERR_PUBKEY_UNSAFE_PATH');
    }
    const abs = path.resolve(pubkeyPath);
    if (hasUnsafeAncestorDirectory(abs)) {
      throw new Error('ERR_PUBKEY_SYMLINK_FORBIDDEN');
    }
    const readRes = readFileBoundedNoFollowSync(abs, { maxBytes: 64 * 1024, encoding: 'utf8' });
    if (!readRes.ok) {
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK) {
        throw new Error('ERR_PUBKEY_HARDLINK_FORBIDDEN');
      }
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK || readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR) {
        throw new Error('ERR_PUBKEY_SYMLINK_FORBIDDEN');
      }
      throw new Error(`ERR_PUBKEY_READ_FAILED:${readRes.kind || 'UNKNOWN'}`);
    }
    return readRes.text;
  }

  function buildAddRepoTrustPayload(args, repo) {
    const pubkeyPath = readCliFlagVal(args, '--pubkey');
    const publicKeyPem = pubkeyPath ? readBoundedPubkeyPem(pubkeyPath) : null;
    const idsRaw = readCliFlagVal(args, '--plugin-ids');
    const allowedPluginIds = idsRaw ? idsRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
    return {
      addRepo: {
        repo,
        ...(publicKeyPem ? { publicKeyPem } : {}),
        requireSignature: hasCliFlag(args, '--require-sig'),
        allowedPluginIds,
      },
    };
  }

  function executeTrustSourceRepoAction(ctx, sub, args, repo) {
    if (!repo || repo.startsWith('-')) return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    const payload = sub === 'add-repo' ? buildAddRepoTrustPayload(args, repo) : { removeRepo: repo };
    return store.manageTrustedSources(ctx, payload, { hostVersion });
  }

  function executeTrustSourceSubcommand(ctx, args) {
    if (typeof store.manageTrustedSources !== 'function') {
      return { ok: false, reason: 'ERR_TRUSTED_SOURCES_UNSUPPORTED' };
    }
    const sub = args[1];
    if (sub === 'list') {
      validateCliAllowedArgs(args, new Set([]), 0, 2);
      return store.manageTrustedSources(ctx, null, { hostVersion });
    }
    if (sub === 'add-owner' || sub === 'remove-owner') {
      const positionals = validateCliAllowedArgs(args, new Set([]), 1, 2);
      const owner = positionals[0];
      if (!owner || owner.startsWith('-')) return { ok: false, reason: 'ERR_INVALID_GITHUB_OWNER' };
      const patch = sub === 'add-owner' ? { addOwner: owner } : { removeOwner: owner };
      return store.manageTrustedSources(ctx, patch, { hostVersion });
    }
    if (sub === 'add-repo') {
      const positionals = validateCliAllowedArgs(args, new Set(['--pubkey', '--require-sig', '--plugin-ids']), 1, 2);
      return executeTrustSourceRepoAction(ctx, sub, args, positionals[0]);
    }
    if (sub === 'remove-repo') {
      const positionals = validateCliAllowedArgs(args, new Set([]), 1, 2);
      return executeTrustSourceRepoAction(ctx, sub, args, positionals[0]);
    }
    throw new Error(`Unsupported trust-source subcommand: ${String(sub || '')}`);
  }

  function executeTrustSubcommand(ctx, args) {
    if (!trust) return { ok: false, reason: 'ERR_TRUST_POLICY_PORT_NOT_CONFIGURED' };
    const sub = args[1];
    if (sub === 'approve') {
      const positionals = validateCliAllowedArgs(args, new Set(['--json']), 1, 2);
      if (!positionals[0] || positionals[0].startsWith('-')) {
        return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
      }
      return trust.approvePlugin(ctx, positionals[0]);
    }
    if (sub === 'revoke') {
      const positionals = validateCliAllowedArgs(args, new Set(['--json']), 1, 2);
      if (!positionals[0] || positionals[0].startsWith('-')) {
        return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
      }
      return trust.revokePlugin(ctx, positionals[0]);
    }
    if (sub === 'list') {
      validateCliAllowedArgs(args, new Set(['--json']), 0, 2);
      return trust.listApproved(ctx);
    }
    throw new Error(`Unsupported trust subcommand: ${String(sub || '')}`);
  }

  async function executeInstallGitHubFlag(ctx, args, ghIdx) {
    validateCliAllowedArgs(args, new Set(['--install-github', '--ref']), 0, 0);
    const repoUrl = args[ghIdx + 1];
    if (!repoUrl || repoUrl.startsWith('-')) return { ok: false, reason: 'ERR_MISSING_GITHUB_URL' };
    if (typeof store.installFromGitHub !== 'function') return { ok: false, reason: 'ERR_GITHUB_INSTALL_UNSUPPORTED' };
    return store.installFromGitHub(ctx, repoUrl, { ref: readCliFlagVal(args, '--ref'), hostVersion });
  }

  async function executeReconcileFlag(ctx, args) {
    validateCliAllowedArgs(
      args,
      new Set(['--reconcile', '--handoff', '--relaunch', '--force-macos', '--parent-pid', '--prev-bundle-sha', '--ack-file', '--wait-timeout']),
      0,
      0
    );
    if (typeof lifecycle.reconcileHost !== 'function') return { ok: false, reason: 'ERR_RECONCILE_UNSUPPORTED' };
    const parentPidRaw = readCliFlagVal(args, '--parent-pid');
    const waitTimeoutRaw = readCliFlagVal(args, '--wait-timeout');
    return lifecycle.reconcileHost(ctx, {
      hostVersion,
      handoff: hasCliFlag(args, '--handoff'),
      relaunch: hasCliFlag(args, '--relaunch'),
      forceMacAutoRepatch: hasCliFlag(args, '--force-macos'),
      parentPid: parentPidRaw !== null ? parseStrictPositiveIntFlag(parentPidRaw, '--parent-pid', { min: 1, max: 2147483647 }) : null,
      prevBundleSha: readCliFlagVal(args, '--prev-bundle-sha'),
      ackFilePath: readCliFlagVal(args, '--ack-file'),
      waitTimeoutMs:
        waitTimeoutRaw !== null ? parseStrictPositiveIntFlag(waitTimeoutRaw, '--wait-timeout', { min: 0, max: 300000 }) : undefined,
    });
  }

  function dispatchManifestFlags(ctx, args) {
    const valIdx = findCliFlagIndex(args, '--validate');
    if (valIdx !== -1) {
      validateCliAllowedArgs(args, new Set(['--validate']), 0, 0);
      return { handled: true, out: validateAddonManifestFileFromCtx(ctx, args[valIdx + 1]) };
    }
    const regIdx = findCliFlagIndex(args, '--register');
    if (regIdx !== -1) {
      validateCliAllowedArgs(args, new Set(['--register']), 0, 0);
      return { handled: true, out: registerAddonManifestFileFromCtx(ctx, args[regIdx + 1]) };
    }
    const unregIdx = findCliFlagIndex(args, '--unregister');
    if (unregIdx !== -1) {
      validateCliAllowedArgs(args, new Set(['--unregister']), 0, 0);
      return { handled: true, out: unregisterAddonManifestFromCtx(ctx, args[unregIdx + 1]) };
    }
    return { handled: false, out: null };
  }

  async function dispatchLifecycleFlags(ctx, args) {
    if (hasCliFlag(args, '--upgrade')) {
      validateCliAllowedArgs(args, new Set(['--upgrade', '--refresh-orig']), 0, 0);
      if (typeof lifecycle.upgradeHost !== 'function') return { handled: true, out: { ok: false, reason: 'ERR_UPGRADE_UNSUPPORTED' } };
      return { handled: true, out: lifecycle.upgradeHost(ctx, { refreshOrig: hasCliFlag(args, '--refresh-orig'), hostVersion }) };
    }
    if (hasCliFlag(args, '--install')) {
      validateCliAllowedArgs(args, new Set(['--install', '--refresh-orig']), 0, 0);
      return { handled: true, out: lifecycle.installHost(ctx, { refreshOrig: hasCliFlag(args, '--refresh-orig'), hostVersion }) };
    }
    if (hasCliFlag(args, '--reconcile')) {
      return { handled: true, out: await executeReconcileFlag(ctx, args) };
    }
    if (hasCliFlag(args, '--launch')) {
      validateCliAllowedArgs(args, new Set(['--launch', '--force-macos']), 0, 0);
      if (typeof lifecycle.launchHost !== 'function') return { handled: true, out: { ok: false, reason: 'ERR_LAUNCH_UNSUPPORTED' } };
      return { handled: true, out: await lifecycle.launchHost(ctx, { hostVersion, forceMacAutoRepatch: hasCliFlag(args, '--force-macos') }) };
    }
    if (hasCliFlag(args, '--rollback')) {
      validateCliAllowedArgs(args, new Set(['--rollback', '--force']), 0, 0);
      return { handled: true, out: lifecycle.rollbackHost(ctx, { force: hasCliFlag(args, '--force') }) };
    }
    return { handled: false, out: null };
  }

  async function dispatchNamedSubcommands(ctx, args) {
    if (args[0] === 'update') return { handled: true, out: await executeUpdateSubcommand(ctx, args) };
    if (args[0] === 'trust-source') return { handled: true, out: executeTrustSourceSubcommand(ctx, args) };
    if (args[0] === 'trust') return { handled: true, out: executeTrustSubcommand(ctx, args) };
    return { handled: false, out: null };
  }

  function extractProfileFromArgs(args, fallbackProfile) {
    let effectiveProfile = fallbackProfile || baseProfile;
    const profIdx = findCliFlagIndex(args, '--profile');
    if (profIdx !== -1) {
      const profileFile = args[profIdx + 1];
      if (!profileFile || profileFile.startsWith('-')) {
        throw new Error('ERR_MISSING_PROFILE_PATH');
      }
      effectiveProfile = loadHostProfileFromFile(profileFile);
      args.splice(profIdx, 2);
      if (findCliFlagIndex(args, '--profile') !== -1) {
        throw new Error('ERR_INVALID_CLI_OPTION:duplicate --profile');
      }
    }
    return effectiveProfile;
  }

  async function runCli(argv = process.argv.slice(2), overrides = null, profile = baseProfile) {
    const args = Array.isArray(argv) ? argv.slice() : [];
    const effectiveProfile = hasCliFlag(args, '--profile') ? extractProfileFromArgs(args, profile) : (profile || baseProfile);
    if (hasCliFlag(args, '--help') || hasCliFlag(args, '-h')) {
      if (args.length !== 1 || (args[0] !== '--help' && args[0] !== '-h')) {
        throw new Error(`ERR_INVALID_CLI_OPTION:${redactSensitiveText(args.join(' '))}`);
      }
      const text = getHelpText();
      process.stdout.write(text + '\n');
      return { ok: true, help: text };
    }
    if (hasCliFlag(args, '--version') || hasCliFlag(args, '-v')) {
      if (args.length !== 1 || (args[0] !== '--version' && args[0] !== '-v')) {
        throw new Error(`ERR_INVALID_CLI_OPTION:${redactSensitiveText(args.join(' '))}`);
      }
      process.stdout.write(hostVersion + '\n');
      return { ok: true, version: hostVersion };
    }

    // Resolve opaque host context strictly ONCE per CLI invocation
    const ctx = resolveContext(overrides, effectiveProfile);

    const sub = await dispatchNamedSubcommands(ctx, args);
    if (sub.handled) return emitCliJson(sub.out);

    if (hasCliFlag(args, '--status') || args.length === 0) {
      validateCliAllowedArgs(args, new Set(['--status']), 0, 0);
      return emitCliJson(buildStatusReportFromCtx(ctx, effectiveProfile), false);
    }
    if (hasCliFlag(args, '--doctor')) {
      validateCliAllowedArgs(args, new Set(['--doctor']), 0, 0);
      return emitCliJson(buildDoctorReportFromCtx(ctx, effectiveProfile), false);
    }

    const manifestRes = dispatchManifestFlags(ctx, args);
    if (manifestRes.handled) return emitCliJson(manifestRes.out);

    const ghIdx = findCliFlagIndex(args, '--install-github');
    if (ghIdx !== -1) return emitCliJson(await executeInstallGitHubFlag(ctx, args, ghIdx));

    const lifeRes = await dispatchLifecycleFlags(ctx, args);
    if (lifeRes.handled) return emitCliJson(lifeRes.out);

    throw new Error(`Unsupported CLI arguments: ${redactSensitiveText(args.join(' '))}`);
  }

  return Object.freeze({
    loadHostProfileFromFile,
    resolveContext,
    buildStatusReport,
    buildDoctorReport,
    validateAddonManifestFile,
    registerAddonManifestFile,
    unregisterAddonManifest,
    getHelpText,
    runCli,
  });
}

module.exports = {
  createCliApp,
  getCliHelpText,
};
