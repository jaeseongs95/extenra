# Extenra v3.3.10 Release Notes

## Highlights
- **Security & Isolation Hardening (`D-0013` / Wave 3 F1-a..d)**
  - Hardened `src/runtime/renderer/promise-safe.js` and `kernel.js` with synchronous `[[PromiseState]]` brand probing, recursive custom-thenable observation (`unwrapThenableChain`), `Object.prototype.then` shadowing, and removal of raw `Promise.resolve` paths.
  - All 4 Promise/thenable bypass vectors are blocked and verified (`promise-safe-immunity` 5/5 PASS), with `dist/runtime/` rebuilt deterministically (`buildSha8: 2733473d`).
- **Zero-Exclusion SonarQube Compliance (`I-0016`)**
  - Replaced Ajv-generated validators (`src/core/generated/`) with a pure zero-dependency JSON Schema Draft-07 validator (`src/core/json-schema-validator.js`) verified for 100% parity against `Ajv` across v1/v2/v3 manifests (`test/unit/json-schema-validator-parity.test.js`).
  - Removed obsolete `scripts/probes/phase1-probes.cjs`, moved `e2e-isolated-runtime.cjs` to `test/e2e/e2e-isolated-runtime.cjs`, removed inline `// NOSONAR` from `scripts/build-remote.js`, and removed all `sonar.exclusions`, `sonar.coverage.exclusions`, and `sonar.test.inclusions` directives from `sonar-project.properties`.
- **Test Fitness-for-Purpose Hardening (`I-0017`)**
  - Remediated all 10 blocking and 4 non-blocking findings across 13 unit and E2E test files (eliminating tautological assertions, dead code, silent skips, and static string checks; adding Isolated World `998` live Tier 1 `showToast`/`confirm`/`prompt` Chromium E2E and live `vm` curated userscript closed-Shadow DOM / `GM_*` closure shadowing verification).
- **Verification Results**
  - Wave 4 Independent Audit: **PASS** (`D-0013`, `I-0016`, `I-0017`, `T-0003`..`T-0006` all `VERIFIED`).
  - Official SonarQube (zero exclusions/suppressions): **Quality Gate `OK`** · `A/A/A/A` · `0` Open Issues · `0` Warnings · **Overall Coverage `97.3%`** · **New Coverage `97.4%`** · **New Duplication `0.0%`**.
  - 2-OS GitHub Actions CI (`ubuntu-latest`, `windows-latest`) & full local `npm run test:all`: **PASS**.
