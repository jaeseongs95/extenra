# Extenra v5.0.0 (2026-12-08)

Major release streamlining Extenra around `AddonManifest.v3`, retiring legacy v1/v2 compatibility layers, consolidating `@extenra/sdk` static verification on a single bundled Acorn AST parser, and strengthening default-deny runtime security boundaries.

## Breaking Changes & Migration Guide

- **`AddonManifest.v3` Only (`schemaVersion: 3`)**: Support for `AddonManifest.v1` and `AddonManifest.v2` schemas, `v2-compat-adapter`, and the legacy `modal-portal` has been removed. Manifests with `schemaVersion !== 3` are rejected fail-closed (`ERR_MANIFEST_SCHEMA_INVALID` during validation; `ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION` during normalization or dynamic registration). Migrate plugins to `AddonManifest.v3` and `AddonContextV3` (`ctx.ui.openModal`, `ctx.ui.openPopup`, `ctx.ui.openPanel`).
- **`settingsBridge.rejectSecrets` Defaults to `true`**: Plaintext secret-like keys and credential values are now rejected by default (`ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN`) across Desktop IPC, Remote Host Bridge, Remote Web persistence, and `@extenra/sdk` test host boundaries. Move credentials into `ctx.secrets` (or explicitly set `settingsBridge.rejectSecrets: false` if an opt-out is required).
- **`sanitizeNetHeaders()` Returns a Null-Prototype Object**: `sanitizeNetHeaders()` now returns an `Object.create(null)` dictionary so sanitized HTTP headers are isolated from `Object.prototype`. Update any callers that rely on `Object.prototype` methods directly on the returned object (use `Object.hasOwn(headers, name)` or `Object.entries(headers)`).
- **Unconditional `service-bus` Declaration Enforcement**: `ctx.services.provide()` unconditionally requires a matching `permissions.services.provide` declaration in `AddonManifest.v3` (the legacy non-v3 bypass has been removed).
- **Canonical Server Diagnostics (`servers[name].diagnostic`)**: `get-states` config scope actions now emit only the structured `servers[name].diagnostic` object (and `needsAuth`) without the duplicate legacy `servers[name].error` string field.
- **Direct Host Bridge Diagnostics**: Renderer kernel and context layers no longer synthesize fallback diagnostics for legacy host bridges that omit `diagnostic`; host bridge implementations (including `@extenra/sdk`'s `createTestHost`) emit canonical `diagnostic` / `hostRefreshDiagnostic` directly on failure.
- **Removed Bookmarklet, V1 ASAR Migration, and Legacy CLI Alias**:
  - Bookmarklet generation (`bookmarklet.txt`, `BOOKMARKLET_MAX_RUNNABLE_CHARS`, and Settings UI copy controls) has been removed; use Userscripts (`@require` or single-file) or the MV3 browser extension.
  - V1 ASAR migration (`--replace-legacy` and `resources/*.orig` fallback lookup) has been removed. The unmanaged direct-patch conflict guard (`ERR_LEGACY_DIRECT_PATCH_DETECTED`) remains active; restore a clean desktop bundle before installing.
  - The legacy `antigravity-addons` binary alias has been removed from `package.json`; use `extenra` or `addon-host`.

### Preserved Ecosystem Compatibility

To keep existing `AddonManifest.v3` plugins and installed desktop/remote setups working smoothly, Extenra v5.0.0 preserves:
- Host profile IDs (`antigravity-desktop`, `antigravity-remote-web`), ASAR loader marker (`ADDON_HOST_LOADER_V2`), loader path, Remote Web asset filenames (`antigravity-remote-host.lib.js`, `antigravity-remote.user.js`), and `antigravity:mcp-config-legacy` scope compatibility.
- Remote Host Bridge `/v1/*` wire protocol and `ag-bridge-v1:` pairing code format.
- `extenra` / `addon-host` and `extenra-addon` / `ag-addon` CLI entrypoints, `ctx.settingsBridge` convenience aliases (`.get()`, `.onChange()`, `.save()`), and top-level `manifest.configBridge` alongside `permissions.configBridge`.

## Highlights

- **Pure `AddonManifest.v3` Kernel & Policy Core**: Eliminates v1/v2 normalization branches, implicit v1 trust inference, and legacy modal/adapter bundles from the Isolated World `998` kernel.
- **Unified Acorn AST Verification in `@extenra/sdk`**: Replaces the hand-rolled fallback JavaScript parser with a standalone bundled Acorn 8.19 parser (`packages/sdk/dist/acorn.cjs`), guaranteeing full ECMAScript AST fidelity even in zero-`node_modules` standalone installs.
- **Stronger Default-Deny Defaults**: Enables `settingsBridge.rejectSecrets` by default, returns null-prototype header dictionaries from `sanitizeNetHeaders()`, and enforces `permissions.services.provide` unconditionally.

## Security

- **Default-Deny Plaintext Secret Blocking**: Protects all `settingsBridge`-enabled plugins from accidental plaintext secret persistence unless explicitly opted out, and flags `rejectSecrets: false` as a permission expansion during plugin updates.
- **Prototype-Isolated Sanitized Headers**: Returns `Object.create(null)` from `sanitizeNetHeaders()` to prevent prototype-chain lookups on sanitized HTTP header maps.
- **Unified Full-Spec Static AST Verification**: Eliminates parser divergence in `@extenra/sdk` by running all static sink scans through Acorn 8.19 with fail-closed behavior if the parser cannot be loaded.
- **Modern Standard Web Encoding Primitives**: Removes deprecated `escape()` / `unescape()` and manual UTF-8 fallback loops across Remote Web and core/renderer modules in favor of captured primordial `TextEncoder` / `TextDecoder`.

## Changed

- **Version Alignment (`5.0.0`)**: Updated Extenra runtime, `@extenra/sdk`, reusable GitHub Actions template (`packages/sdk/templates/addon-release.yml`), and supported version policy (`SECURITY.md` / `SECURITY.ko.md` -> `5.0.x`).
- **SDK Standalone Bundling**: `npm run build:sdk` now bundles Acorn into `packages/sdk/dist/acorn.cjs` and ships only `schemas/addon-manifest.v3.schema.json`.
- **Runtime Build Simplification**: Removed dead Ajv standalone validator generation and v1/v2 schema/module entries from `scripts/build-runtime.js` and `scripts/build-remote.js`.

## Removed

- `schemas/addon-manifest.v1.schema.json`, `schemas/addon-manifest.v2.schema.json`, and `docs/SPEC_ADDON_MANIFEST_V1{,.ko}.md`
- `src/runtime/renderer/v2-compat-adapter.js` and `src/runtime/renderer/modal-portal.js`
- `packages/sdk/src/js-fallback-parser.js`
- Remote Web bookmarklet build pipeline and Desktop Settings UI bookmarklet controls
- `--replace-legacy` CLI option and V1 ASAR `resources/*.orig` migration logic
- Legacy `antigravity-addons` `package.json` binary alias, `isAllowedHubUrl` export alias, and duplicate `servers[name].error` config action field

## Upgrading & Verification

- Verify all installed plugins use `AddonManifest.v3` (`schemaVersion: 3`) and run **Node.js `>= 24.0.0`**:

```bash
node -v
node ./bin/addon-host.js --doctor
node ./bin/addon-host.js --upgrade
```

- Restart the desktop host application after upgrading, then rebuild connected Remote Web bundles:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v4.1.0...v5.0.0

---

# Extenra v5.0.0 (한국어)

배포일: 2026-12-08

Extenra를 `AddonManifest.v3` 단일 계약 중심으로 정비하고 레거시 v1/v2 호환 계층을 일괄 제거하며, `@extenra/sdk` 정적 검증을 단일 번들 Acorn AST 파서로 통합하고 기본 거부(default-deny) 보안 경계를 강화한 메이저 릴리즈입니다.

## 주요 호환성 변경사항(Breaking Changes) 및 마이그레이션 가이드

- **`AddonManifest.v3` 전용화 (`schemaVersion: 3`)**: `AddonManifest.v1` / `v2` 스키마, `v2-compat-adapter`, 레거시 `modal-portal`이 제거되었습니다. `schemaVersion !== 3` 매니페스트는 fail-closed로 거부됩니다(검증 시 `ERR_MANIFEST_SCHEMA_INVALID`, 정규화·동적 등록 시 `ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION`). 모든 플러그인은 `AddonManifest.v3` 및 `AddonContextV3`(`ctx.ui.openModal`, `ctx.ui.openPopup`, `ctx.ui.openPanel`)으로 전환해야 합니다.
- **`settingsBridge.rejectSecrets` 기본값 `true` 전환**: 별도로 해제하지 않는 한 Desktop IPC, Remote Host Bridge, 원격 웹 저장소 및 `@extenra/sdk` 테스트 호스트 전 경계에서 평문 시크릿 키·자격 증명 저장이 기본 차단(`ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN`)됩니다. 자격 증명은 `ctx.secrets`로 이전하세요(의도적 해제가 필요한 경우 `settingsBridge.rejectSecrets: false` 명시).
- **`sanitizeNetHeaders()`의 null 프로토타입 객체 반환**: `sanitizeNetHeaders()`가 이제 `Object.create(null)` 딕셔너리를 반환하여 정제된 HTTP 헤더 맵을 `Object.prototype`과 완전히 격리합니다. 반환 객체에서 `Object.prototype` 메서드를 직접 호출하는 코드는 `Object.hasOwn(headers, name)` 또는 `Object.entries(headers)`를 사용하도록 수정하세요.
- **`service-bus` 선언 검증 무조건 강제**: `ctx.services.provide()`가 예외 없이 `AddonManifest.v3`의 `permissions.services.provide` 선언을 검증합니다(비-v3 우회 경로 제거).
- **표준 서버 진단 투영 (`servers[name].diagnostic`)**: `get-states` 설정 스코프 액션이 중복된 레거시 `servers[name].error` 문자열 없이 표준 구조화 `servers[name].diagnostic` 객체(및 `needsAuth`)만 반환합니다.
- **호스트 브리지 직접 진단 방출**: 렌더러 커널과 컨텍스트 계층의 레거시 진단 폴백 합성이 제거되었습니다. 모든 호스트 브리지 구현체(`@extenra/sdk`의 `createTestHost` 포함)는 실패 시 `diagnostic` / `hostRefreshDiagnostic`을 직접 방출해야 합니다.
- **북마클릿·V1 ASAR 마이그레이션·레거시 CLI 별칭 제거**:
  - 북마클릿 생성 파이프라인(`bookmarklet.txt`, `BOOKMARKLET_MAX_RUNNABLE_CHARS`, 설정 UI 복사 컨트롤)이 제거되었습니다. 유저스크립트(`@require` 또는 단일 파일)나 MV3 브라우저 확장을 사용하세요.
  - V1 ASAR 마이그레이션(`--replace-legacy` 및 `resources/*.orig` 폴백 조회)이 제거되었습니다. 비관리 직접 패치 충돌 가드(`ERR_LEGACY_DIRECT_PATCH_DETECTED`)는 유지되므로, 충돌 시 순정 호스트 번들을 복원한 뒤 `--install`을 실행하세요.
  - `package.json`의 레거시 `antigravity-addons` 바이너리 별칭이 제거되었습니다. `extenra` 또는 `addon-host`를 사용하세요.

### 보존되는 생태계 호환 경계

기존 `AddonManifest.v3` 플러그인과 설치된 데스크톱·원격 웹 환경이 원활히 동작하도록 아래 경계는 `v5.0.0`에서도 그대로 유지됩니다:
- 호스트 프로필 ID(`antigravity-desktop`, `antigravity-remote-web`), ASAR 로더 마커(`ADDON_HOST_LOADER_V2`), 로더 경로, 원격 웹 배포 파일명(`antigravity-remote-host.lib.js`, `antigravity-remote.user.js`) 및 `antigravity:mcp-config-legacy` 스코프 호환성.
- Remote Host Bridge `/v1/*` 유선 프로토콜 및 `ag-bridge-v1:` 페어링 코드 형식.
- `extenra` / `addon-host` 및 `extenra-addon` / `ag-addon` CLI 진입점, `ctx.settingsBridge` 단축 별칭(`.get()`, `.onChange()`, `.save()`), 최상위 `manifest.configBridge` 선언.

## 핵심 변경사항

- **순수 `AddonManifest.v3` 커널 및 정책 코어**: Isolated World `998` 커널과 코어 검증 계층에서 v1/v2 정규화 분기, 암묵적 v1 신뢰 추론, 레거시 모달·어댑터 번들을 완전히 제거했습니다.
- **`@extenra/sdk` Acorn AST 검증 단일화**: 자체 유지하던 폴백 자바스크립트 파서를 제거하고 자립형 번들 Acorn 8.19 파서(`packages/sdk/dist/acorn.cjs`)를 동봉하여 `node_modules` 없는 단독 설치 환경에서도 완전한 ECMAScript AST 정적 검증을 제공합니다.
- **강화된 기본 거부(Default-Deny) 기본값**: `settingsBridge.rejectSecrets` 기본 활성화, `sanitizeNetHeaders()` null 프로토타입 반환, `permissions.services.provide` 무조건 강제를 적용했습니다.

## 보안 강화

- **기본 거부 평문 시크릿 차단**: 모든 `settingsBridge` 사용 플러그인에서 평문 시크릿 저장을 기본 차단하며, 업데이트 시 `rejectSecrets: false`로 완화되는 변경을 권한 확장으로 탐지합니다.
- **프로토타입 격리 정제 헤더**: `sanitizeNetHeaders()`가 `Object.create(null)`을 반환해 정제된 헤더 객체의 프로토타입 체인 조회를 원천 차단합니다.
- **표준 단일 AST 정적 검증**: `@extenra/sdk`의 모든 정적 싱크 검사를 Acorn 8.19 단일 경로로 통합하고 파서 로드 실패 시 fail-closed로 동작합니다.
- **표준 웹 인코딩 원시 API 통합**: 원격 웹 및 코어·렌더러 모듈의 폐기된 `escape()` / `unescape()` 및 수동 UTF-8 폴백 루프를 캡처된 원시 `TextEncoder` / `TextDecoder`로 통일했습니다.

## 개선 및 변경

- **버전 동기화 (`5.0.0`)**: Extenra 런타임, `@extenra/sdk`, 재사용 GitHub Actions 워크플로 템플릿(`packages/sdk/templates/addon-release.yml`) 및 보안 지원 정책(`SECURITY.md` / `SECURITY.ko.md` -> `5.0.x`)을 일괄 갱신했습니다.
- **SDK 자립형 패키징 고도화**: `npm run build:sdk`가 Acorn을 `packages/sdk/dist/acorn.cjs`로 함께 번들하고 `schemas/addon-manifest.v3.schema.json`만 배포합니다.
- **런타임 빌드 단순화**: `scripts/build-runtime.js` 및 `scripts/build-remote.js`에서 미사용 Ajv 단독 검증기 생성 및 v1/v2 스키마·모듈 항목을 정리했습니다.

## 제거됨

- `schemas/addon-manifest.v1.schema.json`, `schemas/addon-manifest.v2.schema.json`, `docs/SPEC_ADDON_MANIFEST_V1{,.ko}.md`
- `src/runtime/renderer/v2-compat-adapter.js`, `src/runtime/renderer/modal-portal.js`
- `packages/sdk/src/js-fallback-parser.js`
- 원격 웹 북마클릿 빌드 파이프라인 및 데스크톱 설정 UI 북마클릿 복사 컨트롤
- `--replace-legacy` CLI 옵션 및 V1 ASAR `resources/*.orig` 마이그레이션 로직
- 레거시 `antigravity-addons` `package.json` 바이너리 별칭, `isAllowedHubUrl` 내보내기 별칭 및 중복 `servers[name].error` 설정 액션 필드

## 업그레이드 및 검증 정보

- 설치된 모든 플러그인이 `AddonManifest.v3`(`schemaVersion: 3`)인지 확인하고 **Node.js `>= 24.0.0`** 환경에서 업그레이드하세요:

```bash
node -v
node ./bin/addon-host.js --doctor
node ./bin/addon-host.js --upgrade
```

- 업그레이드 후 데스크톱 호스트 앱을 1회 재시작하고 연결된 원격 웹(Remote Web) 번들을 다시 빌드하세요:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v4.1.0...v5.0.0
