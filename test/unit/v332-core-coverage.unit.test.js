'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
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
} = require('./v332-core-coverage.helpers');
veridgerKind('UNIT');

test('TC-CORE-03: host-profile-port, update-survival-port, fs-port, host-ports, and trust-policy-port contracts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0106', () => {
  const baseProfile = { id: 'p1', resolvePaths: () => ({}) };
  assert.equal(validateHostProfile(null).reason, 'INVALID_HOST_PROFILE_OBJECT');
  assert.equal(validateHostProfile({ id: '' }).reason, 'MISSING_HOST_PROFILE_FIELD:id');
  assert.equal(validateHostProfile({ id: 'p1' }).reason, 'MISSING_HOST_PROFILE_RESOLVE_PATHS');
  assert.equal(validateHostProfile({ ...baseProfile, compatibleHostProfiles: [1] }).reason, 'INVALID_HOST_PROFILE_COMPATIBLE_PROFILES');
  assert.equal(validateHostProfile({ ...baseProfile, supportedCapabilities: [] }).reason, 'INVALID_HOST_PROFILE_SUPPORTED_CAPABILITIES');
  assert.equal(validateHostProfile({ ...baseProfile, resolveConfigScopes: 'nope' }).reason, 'INVALID_HOST_PROFILE_RESOLVE_CONFIG_SCOPES');
  assert.equal(validateHostProfile({ ...baseProfile, uiSurfaces: [] }).reason, 'INVALID_HOST_PROFILE_UI_SURFACES');
  assert.equal(validateHostProfile({ ...baseProfile, uiSurfaces: { main: null } }).reason, 'INVALID_HOST_PROFILE_UI_SURFACE:main');
  assert.equal(validateHostProfile({ ...baseProfile, uiSurfaces: { main: { selectors: [''] } } }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiSurfaces: { main: { priority: NaN } } }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiSurfaces: { main: { safeInsets: [] } } }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiSurfaces: { main: { safeInsets: { top: -1 } } } }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiGridMerges: 'bad' }).reason, 'INVALID_HOST_PROFILE_UI_GRID_MERGES');
  assert.equal(validateHostProfile({ ...baseProfile, uiGridMerges: [null] }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiGridMerges: [{ section: '', secondary: '.b' }] }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiGridMerges: [{ section: '.a', secondary: '.b', minWidthPx: -1 }] }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiGridMerges: [{ section: '.a', secondary: '.b', columns: 1 }] }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiGridMerges: [{ section: '.a', secondary: '.b', gapPx: -1 }] }).ok, false);
  assert.equal(validateHostProfile({ ...baseProfile, uiGridMerges: [{ section: '.a', secondary: '.b', headerGapPx: -1 }] }).ok, false);
  assert.throws(() => assertValidHostProfile(null), /INVALID_HOST_PROFILE_OBJECT/);
  assert.equal(assertValidHostProfile(baseProfile), baseProfile);

  // update-survival-port
  assert.equal(assertValidUpdateSurvivalConfig(null), null);
  assert.throws(() => assertValidUpdateSurvivalConfig([]), /ERR_UPDATE_SURVIVAL_CONFIG_INVALID/);
  assert.throws(() => assertValidUpdateSurvivalConfig({ updaterModule: 'bad\nmod', method: 'ok' }), /ERR_UPDATE_SURVIVAL_INVALID_UPDATER_MODULE/);
  assert.throws(() => assertValidUpdateSurvivalConfig({ updaterModule: 'mod', method: '123bad' }), /ERR_UPDATE_SURVIVAL_INVALID_METHOD/);
  assert.throws(() => assertValidUpdateSurvivalConfig({ updaterModule: 'mod', method: 'ok', platforms: ['solaris'] }), /ERR_UPDATE_SURVIVAL_INVALID_PLATFORM/);
  const validSurv = assertValidUpdateSurvivalConfig({
    updaterModule: 'electron-updater',
    method: 'quitAndInstall',
    platforms: ['win32', 'win32', 'linux'],
    ackTimeoutMs: 500,
    waitTimeoutMs: 10000,
  });
  assert.deepEqual(validSurv.platforms, ['win32', 'linux']);

  const sha = 'a'.repeat(64);
  const normState = normalizeReconcileState({
    failedBySha256: {
      badsha: { count: 1 },
      [sha]: { count: 0 },
      ['b'.repeat(64)]: { count: 2, reason: 'ERR_X', appVersion: '1.0', lastAttemptAt: '2026-01-01T00:00:00Z' },
    },
    lastSuccess: { asarSha256: sha, appVersion: '1.0', at: '2026-01-01T00:00:00Z' },
    lastRunAt: '2026-01-01T00:00:00Z',
  });
  assert.equal(normState.failedBySha256['b'.repeat(64)].count, 2);
  assert.equal(normState.lastSuccess.asarSha256, sha);

  assert.equal(evaluateReconcileEligibility({ diag: null }).reason, 'DIAG_MISSING');
  assert.equal(evaluateReconcileEligibility({ diag: { asarExists: false } }).reason, 'NO_TARGET');
  assert.equal(evaluateReconcileEligibility({ diag: { asarExists: true, rolledBackAt: '2026-01-01' } }).reason, 'INTENTIONAL_ROLLBACK_PRESERVED');
  assert.equal(evaluateReconcileEligibility({ diag: { asarExists: true, hostInstalled: true, status: 'PATCHED' } }).reason, 'ALREADY_PATCHED');
  assert.equal(evaluateReconcileEligibility({ diag: { asarExists: true, hostInstalled: false, status: 'UNPATCHED' } }).reason, 'NOT_UPDATED_UNPATCHED');
  assert.equal(
    evaluateReconcileEligibility({
      diag: { asarExists: true, status: 'UPDATED_UNPATCHED', updatedUnpatched: true, asarSha256: sha },
      detectOnly: true,
    }).reason,
    'MACOS_DETECT_ONLY'
  );
  const failedState = recordReconcileOutcome(null, { asarSha256: sha, ok: false, reason: 'ERR_PATCH_FAILED' });
  assert.equal(
    evaluateReconcileEligibility({
      diag: { asarExists: true, status: 'UPDATED_UNPATCHED', updatedUnpatched: true, asarSha256: sha },
      state: failedState,
      platform: 'win32',
    }).reason,
    'CIRCUIT_BREAKER_TRIPPED'
  );
  const clearedState = recordReconcileOutcome(failedState, { asarSha256: sha, ok: true, appVersion: '2.0' });
  assert.equal(clearedState.failedBySha256[sha], undefined);
  const transientState = recordReconcileOutcome(null, { asarSha256: sha, ok: false, reason: 'ERR_LOCK_TIMEOUT' });
  assert.equal(transientState.failedBySha256[sha], undefined);

  // Port assertions
  assert.throws(() => assertFileSystemPort(null), /ERR_FS_PORT:INVALID_PORT/);
  assert.throws(() => assertFileSystemPort({}), /ERR_FS_PORT:MISSING_METHOD/);
  const stubFs = {
    existsSync() {}, isFileSync() {}, isDirectorySync() {}, isSymbolicLinkSync() {}, realpathSync() {}, resolve() {},
    normalize() {}, relative() {}, isAbsolute() {}, join() {},
  };
  assert.throws(() => assertFileSystemPort(stubFs), /ERR_FS_PORT:MISSING_PROP:sep/);
  assert.throws(() => assertHostLifecyclePort(null), /ERR_HOST_LIFECYCLE_PORT:INVALID_PORT/);
  assert.throws(() => assertAddonStorePort({}), /ERR_ADDON_STORE_PORT:MISSING_METHOD/);
  assert.throws(() => assertTrustPolicyPort(null), /ERR_TRUST_POLICY_PORT:INVALID_PORT/);
  assert.throws(() => assertTrustPolicyPort({}), /ERR_TRUST_POLICY_PORT:MISSING_METHOD/);

  // TrustPolicy evaluator edge paths
  const trustedManifest = {
    pluginId: 'p1',
    trustLevel: 'trusted',
    capabilities: ['renderer', 'mainHook'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'r.js', format: 'cjs' }, mainHookScript: 'm.js' },
  };
  assert.equal(evaluateTrustDecision(trustedManifest, {}, null, { strictTrustPolicy: false }).effectiveTrustLevel, 'trusted');
  assert.equal(
    evaluateTrustDecision(trustedManifest, { rendererBundleSha256: sha }, { approved: { p1: {} } }, { checkTarget: 'renderer' }).reason,
    'ERR_TRUST_POLICY_MISSING_RENDERER_PIN'
  );
  assert.equal(
    evaluateTrustDecision(trustedManifest, { mainHookBundleSha256: sha }, { approved: { p1: { rendererBundleSha256: sha } } }, { checkTarget: 'mainHook' }).reason,
    'ERR_TRUST_POLICY_MISSING_MAIN_HOOK_PIN'
  );
}));
