'use strict';

const assert = require('node:assert/strict');

const {
  readStateField,
  validateUiCondition,
  evaluateUiCondition,
  validateUiTree,
} = require('../../src/core/ui-schema-validator');

const {
  utf8ByteLength,
  validateSecretKey,
  validateSecretValue,
  validateSecretsPermissions,
  normalizeSecretHeadersSpec,
  resolveSecretHeaders,
} = require('../../src/core/secrets-policy');

const { validateHostProfile, assertValidHostProfile } = require('../../src/core/host-profile-port');

const {
  assertValidUpdateSurvivalConfig,
  normalizeReconcileState,
  evaluateReconcileEligibility,
  recordReconcileOutcome,
} = require('../../src/core/update-survival-port');

const { assertFileSystemPort } = require('../../src/core/fs-port');

const { assertHostLifecyclePort, assertAddonStorePort } = require('../../src/core/host-ports');

const { assertTrustPolicyPort, evaluateTrustDecision } = require('../../src/core/trust-policy-port');

const {
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
  validateServicePermissions,
} = require('../../src/core/service-bus-policy');

const { normalizeManifest } = require('../../src/core/manifest-normalizer');

const {
  normalizeLoopbackTarget,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
} = require('../../src/core/net-policy');

const {
  validatePluginId,
  compareSemver,
  resolveConfinedScriptPath,
  validateAddonManifest,
} = require('../../src/core/manifest-validator');

module.exports = {
  assert,
  readStateField,
  validateUiCondition,
  evaluateUiCondition,
  validateUiTree,
  utf8ByteLength,
  validateSecretKey,
  validateSecretValue,
  validateSecretsPermissions,
  normalizeSecretHeadersSpec,
  resolveSecretHeaders,
  validateHostProfile,
  assertValidHostProfile,
  assertValidUpdateSurvivalConfig,
  normalizeReconcileState,
  evaluateReconcileEligibility,
  recordReconcileOutcome,
  assertFileSystemPort,
  assertHostLifecyclePort,
  assertAddonStorePort,
  assertTrustPolicyPort,
  evaluateTrustDecision,
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
  validateServicePermissions,
  normalizeManifest,
  normalizeLoopbackTarget,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
  validatePluginId,
  compareSemver,
  resolveConfinedScriptPath,
  validateAddonManifest,
};
