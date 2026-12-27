'use strict';

/**
 * Pure vendor- & runtime-neutral TrustPolicyPort contract and Default-Deny evaluator (ISP / DIP).
 *
 * ZERO Node.js fs/path/os/child_process or vendor imports (TC-001 / TC-023).
 */

const { TRUST_LEVELS, CAPABILITIES, RENDERER_ENTRY_MODES, SLOT_KINDS } = require('./domain-enums');

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const TRUST_POLICY_PORT_METHODS = Object.freeze([
  'loadPolicy',
  'verifyPluginTrust',
  'approvePlugin',
  'revokePlugin',
  'listApproved',
]);

/**
 * Verifies that an injected object implements all required `TrustPolicyPort` methods.
 *
 * @param {Record<string, unknown>} port
 * @returns {Record<string, Function>}
 */
function assertTrustPolicyPort(port) {
  if (!port || typeof port !== 'object') {
    throw new Error('ERR_TRUST_POLICY_PORT:INVALID_PORT');
  }
  for (const method of TRUST_POLICY_PORT_METHODS) {
    if (typeof port[method] !== 'function') {
      throw new Error(`ERR_TRUST_POLICY_PORT:MISSING_METHOD:${method}`);
    }
  }
  return port;
}

/**
 * Inspects an addon manifest to enumerate privileged capabilities requiring host trust approval.
 *
 * @param {Record<string, unknown> | null | undefined} manifest
 * @returns {{
 *   hasMainHook: boolean,
 *   hasDocumentTransform: boolean,
 *   hasSettingsBridge: boolean,
 *   hasConfigBridge: boolean,
 *   hasLocalLoopback: boolean,
 *   hasHostServiceProvide: boolean,
 *   hasSecrets: boolean,
 *   requiresTrustApproval: boolean,
 *   privilegedCapabilities: string[],
 * }}
 */
function getPrivilegedRequirements(manifest) {
  const caps = new Set(Array.isArray(manifest && manifest.capabilities) ? manifest.capabilities : []);
  const slots = Array.isArray(manifest && manifest.uiSlots) ? manifest.uiSlots : [];
  const perms = manifest && manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions : null;
  const hasMainHook = caps.has(CAPABILITIES.MAIN_HOOK);
  const hasDocumentTransform =
    slots.some((s) => s && s.slot === SLOT_KINDS.DOCUMENT_TRANSFORM) ||
    Boolean(perms && perms.dom && perms.dom.documentTransform === true);
  const hasSettingsBridge = Boolean(
    manifest &&
      manifest.settingsBridge &&
      typeof manifest.settingsBridge === 'object' &&
      typeof manifest.settingsBridge.fileName === 'string' &&
      manifest.settingsBridge.fileName.length > 0
  );
  const hasTopScopes = Boolean(
    manifest &&
      manifest.configBridge &&
      typeof manifest.configBridge === 'object' &&
      Array.isArray(manifest.configBridge.scopes) &&
      manifest.configBridge.scopes.length > 0
  );
  const hasPermsScopes = Boolean(
    perms &&
      perms.configBridge &&
      typeof perms.configBridge === 'object' &&
      Array.isArray(perms.configBridge.scopes) &&
      perms.configBridge.scopes.length > 0
  );
  const hasConfigBridge = hasTopScopes || hasPermsScopes;
  const hasLocalLoopback = Boolean(
    perms &&
      perms.net &&
      Array.isArray(perms.net.localLoopback) &&
      perms.net.localLoopback.length > 0
  );
  const hasHostServiceProvide = Boolean(
    perms &&
      perms.services &&
      Array.isArray(perms.services.provide) &&
      perms.services.provide.some(
        (entry) => entry && typeof entry.name === 'string' && entry.name.trim().startsWith('host.')
      )
  );
  const hasSecrets = Boolean(
    perms && perms.secrets && typeof perms.secrets === 'object' && !Array.isArray(perms.secrets)
  );
  const required = [];
  if (hasMainHook) required.push(CAPABILITIES.MAIN_HOOK);
  if (hasDocumentTransform) required.push(SLOT_KINDS.DOCUMENT_TRANSFORM);
  if (hasSettingsBridge) required.push('settingsBridge');
  if (hasConfigBridge) required.push('configBridge');
  if (hasLocalLoopback) required.push('net.localLoopback');
  if (hasHostServiceProvide) required.push('services.host');
  if (hasSecrets) required.push('secrets');
  return {
    hasMainHook,
    hasDocumentTransform,
    hasSettingsBridge,
    hasConfigBridge,
    hasLocalLoopback,
    hasHostServiceProvide,
    hasSecrets,
    requiresTrustApproval: required.length > 0 || (manifest && manifest.trustLevel === TRUST_LEVELS.TRUSTED),
    privilegedCapabilities: required,
  };
}

/**
 * Pure Default-Deny trust decision against host-owned trust-policy.json data (v6.0.0 rendererBundleSha256 only).
 *
 * @param {Record<string, unknown>} manifest - Validated/normalized v4 manifest
 * @param {{ rendererBundleSha256?: string | null, mainHookBundleSha256?: string | null }} [digests={}] - Computed from single-read snapshot buffers
 * @param {{ schemaVersion?: number, approved?: Record<string, object> } | null} [policy=null] - Host trust policy
 * @param {{ strictTrustPolicy?: boolean, checkTarget?: 'all' | 'renderer' | 'mainHook' }} [opts={}]
 * @returns {{ ok: boolean, reason?: string, effectiveTrustLevel: string, pinned?: boolean, privilegedCapabilities?: string[], expectedSha256?: string, actualSha256?: string | null }}
 */
function evaluateTrustDecision(
  manifest,
  digests = {},
  policy = null,
  { strictTrustPolicy = true, checkTarget = 'all' } = {}
) {
  const pluginId = manifest && manifest.pluginId;
  const reqs = getPrivilegedRequirements(manifest);

  if (!reqs.requiresTrustApproval) {
    return {
      ok: true,
      effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
      pinned: false,
      privilegedCapabilities: [],
    };
  }

  if (!strictTrustPolicy) {
    return {
      ok: true,
      effectiveTrustLevel: manifest.trustLevel === TRUST_LEVELS.RESTRICTED ? TRUST_LEVELS.RESTRICTED : TRUST_LEVELS.TRUSTED,
      pinned: false,
      privilegedCapabilities: reqs.privilegedCapabilities,
    };
  }

  const approvedMap =
    policy && policy.approved && typeof policy.approved === 'object' && !Array.isArray(policy.approved)
      ? policy.approved
      : null;
  const record = approvedMap && Object.hasOwn(approvedMap, pluginId) ? approvedMap[pluginId] : null;
  if (!record || typeof record !== 'object') {
    return {
      ok: false,
      reason: 'ERR_TRUST_POLICY_NOT_APPROVED',
      effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
      privilegedCapabilities: reqs.privilegedCapabilities,
    };
  }

  const shouldCheckRenderer = checkTarget === 'all' || checkTarget === CAPABILITIES.RENDERER;
  const shouldCheckMainHook = checkTarget === 'all' || checkTarget === CAPABILITIES.MAIN_HOOK;
  const manifestEntry = manifest && Object.hasOwn(manifest, 'entry') ? manifest.entry : null;
  const hasRendererBundle = Boolean(
    manifestEntry &&
      typeof manifestEntry === 'object' &&
      Object.hasOwn(manifestEntry, 'rendererBundle') &&
      manifestEntry.rendererBundle &&
      typeof manifestEntry.rendererBundle === 'object'
  );
  let effectiveRendererMode = RENDERER_ENTRY_MODES.NONE;
  if (manifest && Object.hasOwn(manifest, 'rendererMode') && manifest.rendererMode) {
    effectiveRendererMode = manifest.rendererMode;
  } else if (hasRendererBundle) {
    effectiveRendererMode = RENDERER_ENTRY_MODES.BUNDLE;
  }

  const ownRendererBundleSha = Object.hasOwn(record, 'rendererBundleSha256') ? record.rendererBundleSha256 : undefined;
  const ownMainHookBundleSha = Object.hasOwn(record, 'mainHookBundleSha256') ? record.mainHookBundleSha256 : undefined;
  const digestRendererBundleSha =
    digests && typeof digests === 'object' && Object.hasOwn(digests, 'rendererBundleSha256')
      ? digests.rendererBundleSha256
      : undefined;
  const digestMainHookBundleSha =
    digests && typeof digests === 'object' && Object.hasOwn(digests, 'mainHookBundleSha256')
      ? digests.mainHookBundleSha256
      : undefined;

  if (shouldCheckRenderer) {
    if (effectiveRendererMode === RENDERER_ENTRY_MODES.NONE) {
      if (ownRendererBundleSha !== undefined && ownRendererBundleSha !== null) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
        };
      }
    } else {
      // Fail-closed for any non-NONE renderer mode (including unnormalized manifests).
      if (Object.hasOwn(record, 'rendererSha256') && record.rendererSha256 !== undefined) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_MISSING_RENDERER_PIN',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
        };
      }
      if (!hasRendererBundle || typeof ownRendererBundleSha !== 'string' || !SHA256_HEX_RE.test(ownRendererBundleSha)) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_MISSING_RENDERER_PIN',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
        };
      }
      if (!digestRendererBundleSha || digestRendererBundleSha !== ownRendererBundleSha) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_RENDERER_SHA_MISMATCH',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
          expectedSha256: ownRendererBundleSha,
          actualSha256: digestRendererBundleSha || null,
        };
      }
    }
  }

  if (shouldCheckMainHook) {
    const requireMainHookPin = reqs.hasMainHook || checkTarget === CAPABILITIES.MAIN_HOOK;
    if (!requireMainHookPin) {
      if (ownMainHookBundleSha !== undefined && ownMainHookBundleSha !== null) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_MAIN_HOOK_MODE_MISMATCH',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
        };
      }
    } else {
      if (typeof ownMainHookBundleSha !== 'string' || !SHA256_HEX_RE.test(ownMainHookBundleSha)) {
        return { ok: false, reason: 'ERR_TRUST_POLICY_MISSING_MAIN_HOOK_PIN', effectiveTrustLevel: TRUST_LEVELS.RESTRICTED };
      }
      if (!digestMainHookBundleSha || digestMainHookBundleSha !== ownMainHookBundleSha) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_MAIN_HOOK_SHA_MISMATCH',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
          expectedSha256: ownMainHookBundleSha,
          actualSha256: digestMainHookBundleSha || null,
        };
      }
    }
  }

  return {
    ok: true,
    effectiveTrustLevel: TRUST_LEVELS.TRUSTED,
    pinned: true,
    privilegedCapabilities: reqs.privilegedCapabilities,
  };
}

const trustPolicyPortExports = {
  TRUST_POLICY_PORT_METHODS,
  assertTrustPolicyPort,
  getPrivilegedRequirements,
  evaluateTrustDecision,
};

Object.defineProperty(trustPolicyPortExports, 'SHA256_HEX_RE', {
  enumerable: true,
  get() {
    return new RegExp(SHA256_HEX_RE.source, SHA256_HEX_RE.flags);
  },
});

module.exports = trustPolicyPortExports;
