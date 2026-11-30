# Extenra v3.3.9 Release Notes

## Highlights
- **Quality & Verification: 95%+ SonarQube Overall Code Coverage**
  - Added 4 comprehensive cross-platform unit test suites exercising edge, fault, security, and branch paths across all subsystems (60 new test cases, zero production behavior regressions):
    - `test/unit/v339-cov95-remote-web.test.js` — Remote Web adapters & `scripts/build-remote.js` (`98.60%` line / `90.66%` branch)
    - `test/unit/v339-cov95-main-runtime.test.js` — Main Runtime 11 modules (`99.63%` line / `91.84%` branch)
    - `test/unit/v339-cov95-renderer.test.js` — Renderer Runtime 13 modules (`99.53%` line / `91.91%` branch, 8 files at `100%` line coverage)
    - `test/unit/v339-cov95-electron-cli-scripts.test.js` — Electron adapters, Core, CLI & build scripts (`98.32%` line / `95.42%` branch)
  - Included existing Chromium Remote Web E2E suites (`v23-remote-web-chromium.test.js`, `v30-api-first-chromium.test.js`) in `npm run test:coverage`.
  - Added `sonar.coverage.exclusions=scripts/probes/**,scripts/e2e-*.cjs` in `sonar-project.properties` so standalone probe/E2E harnesses stay under static analysis without skewing production coverage.
- **Verification Results**
  - Ubuntu CI LCOV: **Line `98.83%`** · **Branch `91.20%`** · **Function `96.65%`** · **LCOV Combined `97.09%`** (local).
  - Full `npm run test:all` (`262/262` unit + Electron E2E + `4/4` remote E2E + isolated E2E) passed on Ubuntu & Windows CI and SonarQube Quality Gate `PASSED`.
