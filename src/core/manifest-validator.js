'use strict';

/**
 * Runtime- & vendor-neutral `AddonManifest.v3` validator backed by a zero-dependency
 * JSON Schema validator, injected `FileSystemPort` realpath confinement, compatibility
 * checks (hostProfile, minHostVersion), Default-Deny trust metadata, and v3 normalization.
 *
 * ZERO direct `node:fs`, `node:path`, `node:os`, `node:child_process`, vendor,
 * or runtime `ajv` imports (SOLID DIP — TC-001 / TC-023 / 0-dep AST gate).
 */

/**
 * Recursively freezes a schema object.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function deepFreezeSchema(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreezeSchema(value[key]);
  }
  return value;
}

const MANIFEST_SCHEMA_V3 = deepFreezeSchema(require('../../schemas/addon-manifest.v3.schema.json'));
const { compileSchemaValidator } = require('./json-schema-validator');
const defaultValidateV3 = compileSchemaValidator(MANIFEST_SCHEMA_V3);
const { assertFileSystemPort } = require('./fs-port');
const { normalizeManifest } = require('./manifest-normalizer');
const { getPrivilegedRequirements } = require('./trust-policy-port');
const { validateNetPermissions } = require('./net-policy');
const { validateServicePermissions } = require('./service-bus-policy');
const { validateSecretsPermissions } = require('./secrets-policy');
const {
  TRUST_LEVELS,
  CAPABILITIES,
  HOST_SURFACES,
  SLOT_KINDS,
  SLOT_SCOPES,
  CORE_ERROR_CODES,
} = require('./domain-enums');

const FORBIDDEN_ID_LIST = Object.freeze(['__proto__', 'constructor', 'prototype', 'host']);
const FORBIDDEN_IDS = new Set(FORBIDDEN_ID_LIST);
const RESERVED_SETTINGS_BRIDGE_FILE_LIST = Object.freeze([
  'trust-policy.json',
  'trusted-sources.json',
  'plugin-sources.json',
  'update-state.json',
  'remote-bridge.json',
  'remote-preferences.json',
  'host-preferences.json',
  'secrets-vault.json',
  'port-allocations.json',
  'host-cli.json',
  'config.json',
  'index.json',
  'build-manifest.json',
  'package.json',
]);
const RESERVED_SETTINGS_BRIDGE_FILES = new Set(RESERVED_SETTINGS_BRIDGE_FILE_LIST);
const SETTINGS_FILE_RE = /^[a-z0-9][a-z0-9._-]{1,63}\.json$/;
const WINDOWS_DOS_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)(?:\s*(?:\.|$))/i;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const DIGITS_ONLY_RE = /^\d+$/;
const MAX_SEMVER_LENGTH = 256;

/**
 * Returns whether a settings bridge filename collides with a reserved host file name.
 *
 * @param {string} fileName
 * @returns {boolean}
 */
function isReservedSettingsFileName(fileName) {
  if (typeof fileName !== 'string' || !SETTINGS_FILE_RE.test(fileName)) return true;
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) return true;
  const lower = fileName.toLowerCase();
  if (RESERVED_SETTINGS_BRIDGE_FILES.has(lower)) return true;
  if (lower.endsWith('.orig.json')) return true;
  if (WINDOWS_DOS_DEVICE_RE.test(lower)) return true;
  return false;
}
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * Validates that a `pluginId` matches the canonical lowercase identifier pattern without path hazards.
 *
 * @param {string} pluginId
 * @returns {{ ok: boolean, pluginId?: string, reason?: string }}
 */
function validatePluginId(pluginId) {
  if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (pluginId.includes('..') || pluginId.endsWith('.')) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (FORBIDDEN_IDS.has(pluginId) || pluginId.startsWith('host.') || WINDOWS_DOS_DEVICE_RE.test(pluginId)) {
    return { ok: false, reason: 'ERR_FORBIDDEN_PLUGIN_ID' };
  }
  return { ok: true, pluginId };
}

/**
 * Parses a strict `MAJOR.MINOR.PATCH` semantic version string.
 *
 * @param {string} ver
 * @returns {{ major: number, minor: number, patch: number, prerelease: string[] | null } | null}
 */
function parseSemver(ver) {
  if (typeof ver !== 'string') return null;
  const trimmed = ver.trim();
  if (!trimmed || trimmed.length > MAX_SEMVER_LENGTH) return null;
  const m = trimmed.match(SEMVER_RE);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = m[4] ? m[4].split('.') : null;
  if (prerelease) {
    for (let i = 0; i < prerelease.length; i += 1) {
      const id = prerelease[i];
      if (DIGITS_ONLY_RE.test(id)) {
        if ((id.length > 1 && id.startsWith('0')) || !Number.isSafeInteger(Number(id))) {
          return null;
        }
      }
    }
  }
  return {
    major,
    minor,
    patch,
    prerelease,
  };
}

/**
 * Compares two semantic version strings (negative when `a < b`, `0` when equal, positive when `a > b`, or `null` when invalid).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number | null}
 */
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = DIGITS_ONLY_RE.test(ia);
    const nb = DIGITS_ONLY_RE.test(ib);
    if (na && nb) return Number(ia) - Number(ib);
    if (na) return -1;
    if (nb) return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

/**
 * Pure JS portable path-only fallback used when `checkExists` is false and no `fsPort` was supplied.
 *
 * @param {string} rawPath
 * @returns {Record<string, unknown>}
 */
function normalizePortableSegments(rawPath) {
  const slashNorm = String(rawPath || '').replace(/\\/g, '/');
  const isAbs = slashNorm.startsWith('/') || /^[A-Za-z]:\//.test(slashNorm);
  const parts = slashNorm.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbs) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }
  return { isAbs, normalized: (isAbs ? '/' : '') + stack.join('/') };
}

function stripTrailingPathSeparators(rawPath) {
  const s = String(rawPath || '');
  let end = s.length;
  while (end > 0 && (s[end - 1] === '/' || s[end - 1] === '\\')) {
    end -= 1;
  }
  return end === s.length ? s : s.slice(0, end);
}

const WINDOWS_RESERVED_ENTRY_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i;

function trimRightDotsAndSpaces(s) {
  let end = s.length;
  while (end > 0 && (s[end - 1] === '.' || s[end - 1] === ' ')) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function hasDisallowedEntrySegmentOrColon(relScript) {
  if (relScript.includes(':')) return true;
  for (const rawSeg of relScript.split(/[\\/]+/)) {
    const clean = trimRightDotsAndSpaces(rawSeg);
    const dotPos = clean.indexOf('.');
    const base = trimRightDotsAndSpaces(dotPos === -1 ? clean : clean.slice(0, dotPos));
    if (WINDOWS_RESERVED_ENTRY_BASE_RE.test(base)) return true;
  }
  return false;
}

/**
 * Resolves a manifest-relative script path strictly within `pluginDir` (and optional `pluginsRootDir`) using an injected {@link import('./fs-port').FileSystemPort}.
 *
 * @param {string} relScript
 * @param {string} pluginDir
 * @param {{ pluginsRootDir?: string | null, checkExists?: boolean, fsPort?: import('./fs-port').FileSystemPort | null }} [options]
 * @returns {{ ok: boolean, resolvedPath?: string, reason?: string }}
 */
function resolveConfinedScriptPath(
  relScript,
  pluginDir,
  { pluginsRootDir = null, checkExists = true, fsPort = null } = {}
) {
  if (typeof relScript !== 'string' || !relScript.trim()) {
    return { ok: false, reason: 'EMPTY_ENTRY_SCRIPT' };
  }
  if (
    relScript.includes('\0') ||
    hasDisallowedEntrySegmentOrColon(relScript) ||
    relScript.startsWith('/') ||
    relScript.startsWith('\\')
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }

  if (!fsPort) {
    if (checkExists) {
      return { ok: false, reason: 'ERR_FS_PORT_REQUIRED' };
    }
    const { isAbs, normalized } = normalizePortableSegments(relScript);
    if (isAbs || !normalized || normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
      return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
    }
    const baseClean = stripTrailingPathSeparators(pluginDir);
    return { ok: true, resolvedPath: baseClean ? `${baseClean}/${normalized}` : normalized };
  }

  const io = assertFileSystemPort(fsPort);
  if (io.isAbsolute(relScript)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  const normalized = io.normalize(relScript);
  if (normalized === '..' || normalized.startsWith(`..${io.sep}`) || normalized.includes(`${io.sep}..${io.sep}`) || normalized.startsWith('..')) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  const resolvedBase = io.resolve(pluginDir);
  const resolvedTarget = io.resolve(resolvedBase, normalized);
  const rel = io.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith('..') || io.isAbsolute(rel)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }

  if (pluginsRootDir) {
    const resolvedRoot = io.resolve(pluginsRootDir);
    const rootRel = io.relative(resolvedRoot, resolvedBase);
    if (!rootRel || rootRel.startsWith('..') || io.isAbsolute(rootRel)) {
      return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
    }
  }

  if (!checkExists) {
    return { ok: true, resolvedPath: resolvedTarget };
  }

  if (!io.existsSync(resolvedTarget) || !io.isFileSync(resolvedTarget)) {
    return { ok: false, reason: 'ERR_ENTRY_SCRIPT_NOT_FOUND', resolvedPath: resolvedTarget };
  }

  try {
    const realBase = io.realpathSync(resolvedBase);
    if (pluginsRootDir) {
      const realRoot = io.realpathSync(io.resolve(pluginsRootDir));
      const realRootRel = io.relative(realRoot, realBase);
      if (!realRootRel || realRootRel.startsWith('..') || io.isAbsolute(realRootRel)) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
      }
    }
    const realTarget = io.realpathSync(resolvedTarget);
    const realRel = io.relative(realBase, realTarget);
    if (!realRel || realRel.startsWith('..') || io.isAbsolute(realRel)) {
      return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
    }
    return { ok: true, resolvedPath: realTarget };
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

function resolveEffectiveHostSurface(hostSurface, hostProfileId) {
  if (typeof hostSurface === 'string' && hostSurface.trim()) {
    return hostSurface.trim();
  }
  if (typeof hostProfileId === 'string' && hostProfileId.endsWith('-remote-web')) {
    return HOST_SURFACES.REMOTE_WEB;
  }
  if (typeof hostProfileId === 'string' && hostProfileId.endsWith('-desktop')) {
    return HOST_SURFACES.DESKTOP;
  }
  return null;
}

function validateHostProfileCompatibility(compat, hostProfileId, compatibleHostProfiles) {
  if (!hostProfileId) return null;
  if (Array.isArray(compat.excludeHostProfiles) && compat.excludeHostProfiles.includes(hostProfileId)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
      errors: [`Host profile "${hostProfileId}" is excluded by compatibility.excludeHostProfiles`],
    };
  }
  if (Array.isArray(compat.hostProfiles) && compat.hostProfiles.length > 0) {
    if (!compat.hostProfiles.includes(hostProfileId)) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
        errors: [`Requires hostProfile in [${compat.hostProfiles.join(', ')}], current is "${hostProfileId}"`],
      };
    }
    return null;
  }
  if (compat.hostProfile && compat.hostProfile !== hostProfileId) {
    const acceptedCompat =
      Array.isArray(compatibleHostProfiles) && compatibleHostProfiles.includes(compat.hostProfile);
    if (!acceptedCompat) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
        errors: [`Requires hostProfile "${compat.hostProfile}", current is "${hostProfileId}"`],
      };
    }
  }
  return null;
}

function validateMinHostVersionCompatibility(minHostVersion, hostVersion) {
  if (!minHostVersion) return null;
  if (!parseSemver(minHostVersion)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: [`Invalid SemVer 2.0.0 minHostVersion: ${minHostVersion}`],
    };
  }
  if (hostVersion !== undefined) {
    const cmp = compareSemver(hostVersion, minHostVersion);
    if (cmp === null || cmp < 0) {
      return {
        ok: false,
        reason: 'ERR_INCOMPATIBLE_HOST_VERSION',
        errors: [`Requires hostVersion >= ${minHostVersion}, current is ${hostVersion}`],
      };
    }
  }
  return null;
}

function validateCompatibilityBlock(compat, { hostSurface, hostProfileId, compatibleHostProfiles, hostVersion }) {
  if (!compat) return null;
  const effectiveHostSurface = resolveEffectiveHostSurface(hostSurface, hostProfileId);
  if (
    effectiveHostSurface &&
    Array.isArray(compat.surfaces) &&
    compat.surfaces.length > 0 &&
    !compat.surfaces.includes(effectiveHostSurface)
  ) {
    return {
      ok: false,
      reason: 'ERR_INCOMPATIBLE_HOST_SURFACE',
      errors: [`Requires host surface in [${compat.surfaces.join(', ')}], current is "${effectiveHostSurface}"`],
    };
  }
  return (
    validateHostProfileCompatibility(compat, hostProfileId, compatibleHostProfiles) ||
    validateMinHostVersionCompatibility(compat.minHostVersion, hostVersion)
  );
}

function filterSupportedCapabilities(caps, supportedCapabilities) {
  const skippedCapabilities = [];
  if (!Array.isArray(supportedCapabilities) || supportedCapabilities.length === 0) {
    return { ok: true, skippedCapabilities };
  }
  const supportedSet = new Set(supportedCapabilities);
  let supportedCount = 0;
  for (const c of caps) {
    if (supportedSet.has(c)) supportedCount += 1;
    else skippedCapabilities.push(c);
  }
  if (supportedCount === 0) {
    return {
      ok: false,
      reason: 'ERR_UNSUPPORTED_HOST_CAPABILITY',
      errors: [
        `None of declared capabilities [${Array.from(caps).join(', ')}] are supported by host [${supportedCapabilities.join(', ')}]`,
      ],
    };
  }
  return { ok: true, skippedCapabilities };
}

function validateCapabilitiesAndEntries(manifest, supportedCapabilities) {
  const caps = new Set(manifest.capabilities || []);
  const supportRes = filterSupportedCapabilities(caps, supportedCapabilities);
  if (!supportRes.ok) return supportRes;
  const entry = manifest.entry || {};
  const checks = [
    [caps.has(CAPABILITIES.RENDERER) && !entry.rendererScript, 'ERR_MISSING_RENDERER_ENTRY', 'Capability "renderer" requires entry.rendererScript'],
    [caps.has(CAPABILITIES.MAIN_HOOK) && !entry.mainHookScript, 'ERR_MISSING_MAIN_HOOK_ENTRY', 'Capability "mainHook" requires entry.mainHookScript'],
    [!caps.has(CAPABILITIES.RENDERER) && Boolean(entry.rendererScript), 'ERR_UNDECLARED_RENDERER_CAPABILITY', 'entry.rendererScript declared without "renderer" capability'],
    [!caps.has(CAPABILITIES.MAIN_HOOK) && Boolean(entry.mainHookScript), 'ERR_UNDECLARED_MAIN_HOOK_CAPABILITY', 'entry.mainHookScript declared without "mainHook" capability'],
  ];
  for (const [failed, reason, message] of checks) {
    if (failed) return { ok: false, reason, errors: [message] };
  }
  return { ok: true, caps, skippedCapabilities: supportRes.skippedCapabilities, entry };
}

function validateDocumentTransformSlot(slotDef, manifest) {
  if (slotDef.shadow === true) {
    return {
      ok: false,
      reason: 'ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW',
      errors: ['document-transform slot cannot set shadow: true'],
    };
  }
  if (slotDef.scope !== SLOT_SCOPES.NATIVE_HOST_ONLY) {
    return {
      ok: false,
      reason: 'ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED',
      errors: ['document-transform slot MUST explicitly set scope: "native-host-only"'],
    };
  }
  if (manifest.isolation && manifest.isolation.respectsNoTranslate === false) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE,
      errors: ['document-transform addons must keep isolation.respectsNoTranslate !== false'],
    };
  }
  return null;
}

function validateUiSlotsAndDomTransform(manifest, perms) {
  const uiSlots = Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [];
  const seenSlotIds = new Set();
  let hasDocumentTransformSlot = false;
  for (const s of uiSlots) {
    if (seenSlotIds.has(s.slotId)) {
      return {
        ok: false,
        reason: 'ERR_DUPLICATE_SLOT_ID_IN_MANIFEST',
        errors: [`Duplicate slotId "${s.slotId}" within the same manifest`],
      };
    }
    seenSlotIds.add(s.slotId);
    if (s.slot === SLOT_KINDS.DOCUMENT_TRANSFORM) {
      hasDocumentTransformSlot = true;
      const dtErr = validateDocumentTransformSlot(s, manifest);
      if (dtErr) return dtErr;
    }
  }
  if (perms && perms.dom && perms.dom.documentTransform === true) {
    hasDocumentTransformSlot = true;
    if (manifest.isolation && manifest.isolation.respectsNoTranslate === false) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE,
        errors: ['document-transform addons must keep isolation.respectsNoTranslate !== false'],
      };
    }
  }
  return { ok: true, hasDocumentTransformSlot };
}

function validateSettingsBridgeDecl(settingsBridge) {
  if (!settingsBridge || typeof settingsBridge !== 'object') return null;
  if (isReservedSettingsFileName(settingsBridge.fileName)) {
    return {
      ok: false,
      reason: 'ERR_RESERVED_SETTINGS_BRIDGE_FILE',
      errors: [`settingsBridge.fileName "${String(settingsBridge.fileName || '')}" is reserved or invalid`],
    };
  }
  if (
    Object.hasOwn(settingsBridge, 'rejectSecrets') &&
    settingsBridge.rejectSecrets !== undefined &&
    typeof settingsBridge.rejectSecrets !== 'boolean'
  ) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: ['settingsBridge.rejectSecrets must be a boolean'],
    };
  }
  return null;
}

function validateConfigBridgeDecl(manifest) {
  const permsConfig =
    manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions.configBridge : null;
  const configBridgeSource = manifest.configBridge || permsConfig;
  if (!configBridgeSource || typeof configBridgeSource !== 'object' || !Array.isArray(configBridgeSource.scopes)) {
    return null;
  }
  const seenScopes = new Set();
  for (const sc of configBridgeSource.scopes) {
    if (!sc || typeof sc.scopeId !== 'string') continue;
    if (seenScopes.has(sc.scopeId)) {
      return {
        ok: false,
        reason: 'ERR_DUPLICATE_CONFIG_SCOPE_IN_MANIFEST',
        errors: [`Duplicate configBridge scopeId "${sc.scopeId}" within the same manifest`],
      };
    }
    seenScopes.add(sc.scopeId);
  }
  return null;
}

function validateBridgeDeclarations(manifest) {
  return validateSettingsBridgeDecl(manifest.settingsBridge) || validateConfigBridgeDecl(manifest);
}

function validateRestrictedTrustPolicy(caps, hasDocumentTransformSlot, reqs) {
  const forbiddenChecks = [
    [caps.has(CAPABILITIES.MAIN_HOOK), 'ERR_RESTRICTED_MAIN_HOOK_FORBIDDEN', 'Restricted plugins cannot declare "mainHook" capability; requires trustLevel: "trusted" and host trust approval'],
    [hasDocumentTransformSlot, 'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN', 'Restricted plugins cannot declare "document-transform" slot; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasSettingsBridge, 'ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN', 'Restricted plugins cannot declare "settingsBridge"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasConfigBridge, 'ERR_RESTRICTED_CONFIG_BRIDGE_FORBIDDEN', 'Restricted plugins cannot declare "configBridge"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasLocalLoopback, CORE_ERROR_CODES.RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN, 'Restricted plugins cannot declare "permissions.net.localLoopback"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasHostServiceProvide, 'ERR_RESTRICTED_HOST_SERVICE_FORBIDDEN', 'Restricted plugins cannot provide well-known "host.*" services; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasSecrets, CORE_ERROR_CODES.RESTRICTED_SECRETS_FORBIDDEN, 'Restricted plugins cannot declare "permissions.secrets"; requires trustLevel: "trusted" and host trust approval'],
  ];
  for (const [violated, reason, msg] of forbiddenChecks) {
    if (violated) return { ok: false, reason, errors: [msg] };
  }
  return null;
}

function validateManifestPermissions(manifest, perms, effectiveTrustLevel, forbiddenNetHosts) {
  if (!perms) return null;
  if (perms.net) {
    const netCheck = validateNetPermissions(perms.net, {
      trustLevel: effectiveTrustLevel,
      forbiddenHosts: Array.isArray(forbiddenNetHosts) ? forbiddenNetHosts : [],
    });
    if (!netCheck.ok) return { ok: false, reason: netCheck.reason, errors: netCheck.errors || [netCheck.reason] };
  }
  if (perms.secrets) {
    const secretsCheck = validateSecretsPermissions(perms.secrets, { trustLevel: effectiveTrustLevel });
    if (!secretsCheck.ok) {
      return { ok: false, reason: secretsCheck.reason, errors: secretsCheck.errors || [secretsCheck.reason] };
    }
  }
  if (perms.services) {
    const svcCheck = validateServicePermissions(manifest.pluginId, perms.services);
    if (!svcCheck.ok) return { ok: false, reason: svcCheck.reason, errors: svcCheck.errors || [svcCheck.reason] };
  }
  return null;
}

function computePluginDirectory(pluginId, pluginsRootDir, activeFsPort) {
  if (activeFsPort) {
    return pluginsRootDir ? activeFsPort.join(pluginsRootDir, pluginId) : activeFsPort.join('plugins', pluginId);
  }
  return pluginsRootDir ? `${stripTrailingPathSeparators(pluginsRootDir)}/${pluginId}` : `plugins/${pluginId}`;
}

function resolveManifestEntryPaths(manifest, entry, skippedCapabilities, { pluginsRootDir, checkFilesExist, activeFsPort }) {
  const resolvedEntries = { rendererScript: null, mainHookScript: null };
  const pluginDir = computePluginDirectory(manifest.pluginId, pluginsRootDir, activeFsPort);
  const resolveOpts = {
    pluginsRootDir,
    checkExists: Boolean(checkFilesExist && pluginsRootDir),
    fsPort: activeFsPort,
  };
  const pairs = [
    ['rendererScript', CAPABILITIES.RENDERER],
    ['mainHookScript', CAPABILITIES.MAIN_HOOK],
  ];
  for (const [field, cap] of pairs) {
    if (entry[field] && !skippedCapabilities.includes(cap)) {
      const res = resolveConfinedScriptPath(entry[field], pluginDir, resolveOpts);
      if (!res.ok) return { ok: false, reason: res.reason, errors: [`${field}: ${res.reason}`] };
      resolvedEntries[field] = res.resolvedPath;
    }
  }
  return { ok: true, resolvedEntries };
}

function validateManifestEnvelope(manifest, validateV3) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'INVALID_MANIFEST_OBJECT', errors: ['Manifest must be a JSON object'] };
  }
  if (manifest.schemaVersion !== 3) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: [`/schemaVersion must be 3 (got ${String(manifest.schemaVersion)})`],
    };
  }
  if (!validateV3(manifest)) {
    const errors = (validateV3.errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`);
    return { ok: false, reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID, errors };
  }
  const idCheck = validatePluginId(manifest.pluginId);
  if (!idCheck.ok) {
    return { ok: false, reason: idCheck.reason, errors: [`Invalid or forbidden pluginId: ${manifest.pluginId}`] };
  }
  if (manifest.version !== undefined && !parseSemver(manifest.version)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: [`Invalid SemVer 2.0.0 version: ${String(manifest.version)}`],
    };
  }
  return null;
}

/**
 * Creates a reusable addon manifest validator bound to optional schema validators and a {@link import('./fs-port').FileSystemPort}.
 *
 * @param {{ validators?: Record<number, Function> | null, fsPort?: import('./fs-port').FileSystemPort | null }} [deps]
 * @returns {{ validate: (manifest: Record<string, unknown>, opts?: Record<string, unknown>) => Record<string, unknown> }}
 */
function createManifestValidator({ validators = null, fsPort = null } = {}) {
  const defaultFsPort = fsPort ? assertFileSystemPort(fsPort) : null;
  const validateV3 = (validators && validators[3]) || defaultValidateV3;

  function validate(
    manifest,
    {
      pluginsRootDir = null,
      checkFilesExist = false,
      hostProfileId = null,
      hostSurface = null,
      compatibleHostProfiles = null,
      supportedCapabilities = null,
      forbiddenNetHosts = null,
      hostVersion = undefined,
      fsPort: callFsPort = null,
    } = {}
  ) {
    const envErr = validateManifestEnvelope(manifest, validateV3);
    if (envErr) return envErr;

    const compatErr = validateCompatibilityBlock(manifest.compatibility, {
      hostSurface,
      hostProfileId,
      compatibleHostProfiles,
      hostVersion,
    });
    if (compatErr) return compatErr;

    const capRes = validateCapabilitiesAndEntries(manifest, supportedCapabilities);
    if (!capRes.ok) return capRes;

    const perms = manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions : null;
    const bridgeErr = validateBridgeDeclarations(manifest);
    if (bridgeErr) return bridgeErr;

    const slotRes = validateUiSlotsAndDomTransform(manifest, perms);
    if (!slotRes.ok) return slotRes;

    // Declarative trust validation (v3 Default-Deny):
    // - Omitting `trustLevel` defaults to `restricted`; declaring `trustLevel: "trusted"` still
    //   requires host `trust-policy.json` SHA-256 pinning at runtime.
    const declaredTrust = manifest.trustLevel || null;
    const reqs = getPrivilegedRequirements(manifest);
    const effectiveTrustLevel = declaredTrust || TRUST_LEVELS.RESTRICTED;
    if (effectiveTrustLevel === TRUST_LEVELS.RESTRICTED) {
      const trustErr = validateRestrictedTrustPolicy(capRes.caps, slotRes.hasDocumentTransformSlot, reqs);
      if (trustErr) return trustErr;
    }

    const permErr = validateManifestPermissions(manifest, perms, effectiveTrustLevel, forbiddenNetHosts);
    if (permErr) return permErr;

    const activeFsPort = callFsPort ? assertFileSystemPort(callFsPort) : defaultFsPort;
    const entryRes = resolveManifestEntryPaths(manifest, capRes.entry, capRes.skippedCapabilities, {
      pluginsRootDir,
      checkFilesExist,
      activeFsPort,
    });
    if (!entryRes.ok) return entryRes;

    const normalizedManifest = normalizeManifest(manifest);
    return {
      ok: true,
      pluginId: manifest.pluginId,
      sourceSchemaVersion: normalizedManifest.sourceSchemaVersion,
      loadOrder: normalizedManifest.loadOrder,
      trustLevel: effectiveTrustLevel,
      implicitTrustLevel: !declaredTrust,
      requiresTrustApproval: reqs.requiresTrustApproval,
      privilegedCapabilities: reqs.privilegedCapabilities,
      hasDocumentTransformSlot: slotRes.hasDocumentTransformSlot,
      hasSettingsBridge: reqs.hasSettingsBridge,
      hasConfigBridge: reqs.hasConfigBridge,
      hasSecrets: reqs.hasSecrets,
      skippedCapabilities: capRes.skippedCapabilities,
      resolvedEntries: entryRes.resolvedEntries,
      manifest: normalizedManifest,
      rawManifest: manifest,
    };
  }

  return Object.freeze({ validate });
}

const defaultValidator = createManifestValidator();

/**
 * Validates a raw `AddonManifest.v3` object and returns either a normalized result or a structured rejection reason.
 *
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, unknown>} [opts={}]
 * @returns {{
 *   ok: boolean,
 *   reason?: string,
 *   errors?: string[],
 *   pluginId?: string,
 *   sourceSchemaVersion?: number,
 *   loadOrder?: number,
 *   trustLevel?: string,
 *   implicitTrustLevel?: boolean,
 *   requiresTrustApproval?: boolean,
 *   privilegedCapabilities?: string[],
 *   hasDocumentTransformSlot?: boolean,
 *   hasSettingsBridge?: boolean,
 *   hasConfigBridge?: boolean,
 *   hasSecrets?: boolean,
 *   skippedCapabilities?: string[],
 *   resolvedEntries?: Record<string, string | null>,
 *   manifest?: import('./manifest-normalizer').NormalizedAddonManifest,
 *   rawManifest?: Record<string, unknown>,
 * }}
 */
function validateAddonManifest(manifest, opts = {}) {
  return defaultValidator.validate(manifest, opts);
}

const manifestValidatorExports = {
  MANIFEST_SCHEMA_V3,
  isReservedSettingsFileName,
  validatePluginId,
  parseSemver,
  compareSemver,
  resolveConfinedScriptPath,
  createManifestValidator,
  validateAddonManifest,
};

Object.defineProperty(manifestValidatorExports, 'FORBIDDEN_IDS', {
  enumerable: true,
  get() {
    return new Set(FORBIDDEN_ID_LIST);
  },
});
Object.defineProperty(manifestValidatorExports, 'RESERVED_SETTINGS_BRIDGE_FILES', {
  enumerable: true,
  get() {
    return new Set(RESERVED_SETTINGS_BRIDGE_FILE_LIST);
  },
});
Object.defineProperty(manifestValidatorExports, 'SETTINGS_FILE_RE', {
  enumerable: true,
  get() {
    return new RegExp(SETTINGS_FILE_RE.source, SETTINGS_FILE_RE.flags);
  },
});
Object.defineProperty(manifestValidatorExports, 'PLUGIN_ID_RE', {
  enumerable: true,
  get() {
    return new RegExp(PLUGIN_ID_RE.source, PLUGIN_ID_RE.flags);
  },
});

module.exports = manifestValidatorExports;
