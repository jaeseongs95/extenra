# Extenra v3.3.7 Release Notes

## Highlights
- **Fix (`D-0013` / `R1-F2` / `R2-F3`): World 998 Global `Promise.prototype` Pollution Immunity**
  - Introduced shared primordial-captured `src/runtime/renderer/promise-safe.js` (unified with `service-bus.js` and wired across `kernel.js`, `event-bus.js`, and `context-v3.js` with zero duplication).
  - Hardened `renderer-injector.js` and `remote-bootstrap.js` via `kernel.runStagedPlugin()` and `kernel.hardenPromise()` so hostile mutations to `Promise.prototype.then/catch/finally/constructor`, `Promise.resolve/reject`, `Promise[Symbol.species]`, or `Object.prototype.then` cannot bypass async rejection handling, leak partial DOM, or trigger unhandled rejections.
- **Fix (`F2` / `TC-022`): Startup `app.whenReady()` Double-Reconcile Race**
  - Guarded `src/runtime/main/init-main.js` startup `app.whenReady()` hook with `initialMainHookReconcileScheduled` and `disposed` checks so explicit `reconcileMainHooks()` calls and `dispose()`/`will-quit` never race with a redundant automatic reconcile (`hookRuns: 1`, zero `FAILED -> ACTIVATING` flip).
- **Regression & Stability Verification**
  - Restored & expanded `TC-024` adversarial Promise pollution + partial DOM cleanup assertions, added `TC-022` single-run guard, added `TC-D0013-01..03` direct & VM tests (`test/unit/promise-safe-immunity.test.js`), and hardened `TC-V211-002` against Windows parallel timer jitter.
