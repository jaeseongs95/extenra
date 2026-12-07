# Extenra v4.1.0 (2026-12-08)

Feature and security hardening release introducing structured Fail-Closed host diagnostics (`diagnostic` + `ctx.security.sanitizeError()`), end-to-end opt-in plaintext secret blocking for `settingsBridge`, stricter URL syntax and DNS-pinned updater protections, strict SemVer 2.0.0 Node.js version checks, and standalone `@extenra/sdk` packaging.

## Highlights

- **Structured Host Diagnostics & `ctx.security.sanitizeError()`**: Every host bridge failure now returns a deeply frozen `diagnostic` payload (`{ code, category, httpStatus, retryable, safeSummary }`) alongside existing `.reason` fields, paired with `ctx.env.capabilities.hasStructuredDiagnostics` and an always-available `ctx.security.sanitizeError(err, opts?)` helper.
- **Opt-In `settingsBridge.rejectSecrets: true`**: Addons can declare `settingsBridge.rejectSecrets: true` in `AddonManifest.v3` to block plaintext secret storage across Desktop IPC, Remote Host Bridge, Remote Web persistence, and `@extenra/sdk` test host boundaries.
- **Standalone `@extenra/sdk` Packaging & `--manifest` Support**: `@extenra/sdk` now ships self-contained zero-dependency bundles (`@extenra/sdk/browser`, `@extenra/sdk/test-host`, `@extenra/sdk/cli`), automatic `addon-manifest.v3.json` / `addon-manifest.json` discovery, and explicit `--manifest <path>` support.

## Security

- **Fail-Closed Host Error Boundaries**: Replaced raw exception and upstream error propagation across Desktop IPC, Remote Host Bridge, network broker, and updater boundaries with closed allowlisted diagnostic codes and safe summaries, while upgrading `ctx.security.redactText()` to a linear-time primordial-safe implementation.
- **Strict URL Pre-Parse Gate & DNS-Pinned Updaters**: Applied a shared pre-parse URL syntax gate across network policies, origin checks, OAuth URL validation, and external link handlers; expanded private IP classification to cover IPv4-embedded IPv6 address ranges; and added DNS pre-resolution with IP + TLS SNI pinning to GitHub addon installers and host/plugin updaters.
- **Settings & Config Filesystem Isolation**: Enforced no-follow regular-file opens, hardlink rejection, exclusive temporary file creation, and desktop-only raw recovery for corrupt configuration files (never exposed over Remote Host Bridge).
- **Shared-Realm Primordial & Static Verification Hardening**: Strengthened primordial isolation in Remote Web secret-header and redirect handling as well as declarative UI tree validation, tightened linear-time regular expression branching budgets and constant-folding coverage in `@extenra/sdk`, and improved strict ECMAScript arrow parameter validation in the zero-dependency fallback parser.

## Added

- **Structured Diagnostic Contract (`HostDiagnostic`)**: Added deeply frozen `diagnostic` (and `hostRefreshDiagnostic` on refresh failures) across `ctx.net`, `ctx.secrets`, `ctx.configBridge`, `ctx.settingsBridge`, `ctx.clipboard`, `ctx.files`, `ctx.env.openExternal`, `ctx.ui.openHostBridgeDialog`, and `ctx.updates`, with `ctx.env.capabilities.hasStructuredDiagnostics: true`.
- **`ctx.security.sanitizeError(err, opts?)`**: Always-available Fail-Closed error normalizer accessible to both `trusted` and `restricted` addons across Desktop and Remote Web.
- **`settingsBridge.rejectSecrets`**: Optional boolean field in `AddonManifest.v3` schema, TypeScript definitions, and all host/remote/SDK persistence boundaries.
- **Standalone `@extenra/sdk` Entrypoints & CLI Options**: Added explicit package `exports` (`"."`, `"./browser"`, `"./test-host"`, `"./cli"`), deterministic `npm run build:sdk` / `npm run check:sdk`, and `ag-addon --manifest <path>` flag handling with `addon-manifest.v3.json` / `addon-manifest.json` auto-discovery.

## Changed

- **Strict SemVer 2.0.0 Runtime Version Enforcement**: Unified Node.js `>= 24.0.0` version checks across Extenra CLI, manifest validator, and `@extenra/sdk` CLI to enforce strict SemVer 2.0.0 parsing (rejecting malformed identifiers, leading zeros, and pre-`24.0.0` prereleases while allowing `>= 24.0.0` stable releases and higher-patch prereleases).
- **Deterministic Release Archive GZIP Headers**: Pinned RFC 1952 GZIP timestamp and OS header bytes in runtime release tarballs for cross-OS byte-exact reproducibility.
- **Reusable Workflow Template & Documentation**: Updated `@extenra/sdk` to `4.1.0` in `packages/sdk/templates/addon-release.yml`, refreshed `SECURITY.md` / `SECURITY.ko.md` supported version lines (`4.1.x`), and synchronized API, security model, and getting-started documentation.

## Fixed

- **Own-Property Update State Lookups**: Restricted plugin update source and cached plugin state dictionary lookups to own plain-object records.
- **Strict Return-Shape Documentation Parity**: Aligned trust-decision JSDoc annotations with optional return properties and strengthened automated JSDoc contract verification.

## Upgrading & Verification

- Ensure your environment is running **Node.js `>= 24.0.0`**, then upgrade an existing desktop installation:

```bash
node -v
node ./bin/addon-host.js --upgrade
```

- Restart the desktop host application after upgrading, then rebuild connected Remote Web bundles:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- Addons opting in to `settingsBridge.rejectSecrets: true` should declare `compatibility.minHostVersion: "4.1.0"`.
- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v4.0.1...v4.1.0

---

# Extenra v4.1.0 (한국어)

배포일: 2026-12-08

구조화된 Fail-Closed 호스트 진단 계약(`diagnostic` 및 `ctx.security.sanitizeError()`), `settingsBridge` 평문 시크릿 저장 차단 옵트인, 엄격한 URL 사전 구문 검증 및 DNS IP 고정 업데이터, 엄격 SemVer 2.0.0 Node.js 버전 검증, 그리고 단독 설치 가능한 `@extenra/sdk` 패키징을 도입한 기능·보안 강화 릴리즈입니다.

## 핵심 변경사항

- **구조화 호스트 진단 및 `ctx.security.sanitizeError()`**: 모든 호스트 브리지 실패 응답이 기존 `.reason` 필드를 유지하면서 깊은 동결 `diagnostic` 객체(`{ code, category, httpStatus, retryable, safeSummary }`)를 함께 반환하며, `ctx.env.capabilities.hasStructuredDiagnostics` 기능 탐지 플래그와 상시 사용 가능한 `ctx.security.sanitizeError(err, opts?)` API를 제공합니다.
- **`settingsBridge.rejectSecrets: true` 옵트인**: `AddonManifest.v3`에 `settingsBridge.rejectSecrets: true`를 선언하면 Desktop IPC, Remote Host Bridge, 원격 웹 저장소 및 `@extenra/sdk` 테스트 호스트 전 경계에서 평문 시크릿 저장을 차단합니다.
- **`@extenra/sdk` 자립 패키징 및 `--manifest` 지원**: 외부 모노레포 없이 단독 실행되는 `@extenra/sdk` 번들(`@extenra/sdk/browser`, `@extenra/sdk/test-host`, `@extenra/sdk/cli`), `addon-manifest.v3.json` / `addon-manifest.json` 자동 탐지 및 `--manifest <path>` 옵션을 지원합니다.

## 보안 강화

- **Fail-Closed 호스트 오류 경계**: Desktop IPC, Remote Host Bridge, 네트워크 브로커 및 업데이터 경계에서 내부 원시 예외나 미정제 원격 오류 문자열이 그대로 노출되지 않도록 폐쇄형 허용 목록 진단 코드와 안전 요약으로 전환하고, `ctx.security.redactText()`를 선형 시간·원시 참조 안전 구현으로 강화했습니다.
- **공용 사전 URL 구문 게이트 및 DNS IP 고정 업데이터**: 네트워크 정책, 출처 검사, OAuth URL 검증 및 외부 링크 열기 경로 전반에 공용 사전 URL 구문 게이트를 적용하고, IPv4 내장 IPv6 주소 대역 차단을 확대했으며, GitHub 애드온 설치기와 호스트·플러그인 업데이터에 사전 DNS 검증 및 IP + TLS SNI 고정 연결을 도입했습니다.
- **설정·환경설정 파일시스템 격리 강화**: 무추적 정규 파일 열기, 하드링크 거부, 배타적 임시 파일 생성을 적용하고 손상된 설정 파일의 원문 복구를 데스크톱 전용으로 제한했습니다(Remote Host Bridge에서는 원문을 노출하지 않음).
- **공유 월드 원시 참조 및 정적 검증 고도화**: 원격 웹 시크릿 헤더·리다이렉트 처리와 선언형 UI 트리 검증의 원시 참조 격리를 강화하고, `@extenra/sdk` 정적 검증기의 선형 시간 정규식 분기 예산과 상수 폴딩 범위를 보강했으며, 무의존성 폴백 파서의 ECMAScript 화살표 함수 매개변수 검증 정확도를 높였습니다.

## 신규 기능

- **구조화 진단 계약(`HostDiagnostic`)**: `ctx.net`, `ctx.secrets`, `ctx.configBridge`, `ctx.settingsBridge`, `ctx.clipboard`, `ctx.files`, `ctx.env.openExternal`, `ctx.ui.openHostBridgeDialog`, `ctx.updates` 실패 응답에 깊은 동결 `diagnostic`(갱신 RPC 실패 시 `hostRefreshDiagnostic` 포함)을 추가하고 `ctx.env.capabilities.hasStructuredDiagnostics: true`를 노출했습니다.
- **`ctx.security.sanitizeError(err, opts?)`**: 데스크톱과 원격 웹의 `trusted`·`restricted` 애드온 모두에서 상시 호출할 수 있는 Fail-Closed 오류 정규화 API를 추가했습니다.
- **`settingsBridge.rejectSecrets`**: `AddonManifest.v3` 스키마, TypeScript 타입 정의 및 전체 호스트·원격·SDK 저장 경계에 선택적 불리언 설정을 추가했습니다.
- **자립 `@extenra/sdk` 진입점 및 CLI 옵션**: 패키지 `exports`(`"."`, `"./browser"`, `"./test-host"`, `"./cli"`), 결정적 `npm run build:sdk` / `npm run check:sdk` 스크립트, 그리고 `ag-addon --manifest <path>` 옵션과 `addon-manifest.v3.json` / `addon-manifest.json` 자동 탐지를 추가했습니다.

## 개선 및 변경

- **엄격 SemVer 2.0.0 런타임 버전 정책 통일**: Extenra CLI, 매니페스트 검증기 및 `@extenra/sdk` CLI의 Node.js `>= 24.0.0` 검증을 엄격한 SemVer 2.0.0 규칙으로 통일해 잘못된 식별자, 선행 `0`, `24.0.0` 미만 프리릴리즈를 일관되게 거부합니다.
- **릴리즈 아카이브 GZIP 헤더 결정성 보장**: 런타임 릴리즈 아카이브 생성 시 RFC 1952 GZIP 타임스탬프와 OS 바이트를 고정해 운영체제 간 바이트 단위 재현성을 확보했습니다.
- **재사용 워크플로 템플릿 및 문서 동기화**: `packages/sdk/templates/addon-release.yml`의 `@extenra/sdk` 버전을 `4.1.0`으로 갱신하고, `SECURITY.md` / `SECURITY.ko.md` 지원 버전(`4.1.x`) 및 API·보안 모델·시작하기 문서를 동기화했습니다.

## 버그 수정

- **업데이트 상태 자체 속성 조회 보정**: 플러그인 업데이트 소스 및 캐시된 상태 사전 조회를 자체 평면 객체 속성으로 제한했습니다.
- **반환 구조 문서 계약 정합성 보강**: 신뢰 정책 판정 JSDoc 반환 타입의 선택 필드를 실제 반환 구조와 일치시키고 자동 JSDoc 계약 검증을 강화했습니다.

## 업그레이드 및 검증 정보

- 실행 환경이 **Node.js `>= 24.0.0`**인지 확인한 뒤 기존 데스크톱 설치 환경을 업그레이드하세요:

```bash
node -v
node ./bin/addon-host.js --upgrade
```

- 업그레이드 후 데스크톱 호스트 앱을 1회 재시작하고 원격 웹(Remote Web) 번들을 다시 빌드하세요:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- `settingsBridge.rejectSecrets: true` 옵션을 선언하는 애드온은 `compatibility.minHostVersion: "4.1.0"`을 함께 지정하세요.
- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v4.0.1...v4.1.0
