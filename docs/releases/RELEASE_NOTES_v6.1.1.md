# Extenra v6.1.1 Release Notes

**English** | [한국어](#한국어) · [Release Archive](https://github.com/jaeseongs95/extenra/blob/v6.1.1/docs/releases/README.md)

- **Version**: `6.1.1`
- **Release Date**: `2026-12-29`
- **Runtime `buildSha8`**: `583ca5c1` (`79` files)
- **Host Library (`antigravity-remote-host.lib.js`) SHA-256**: `819ff3c8360b9d55648c3ffc2da1ffa869aeeed06fd32295a738c801b173bb9b`
- **Type**: Patch release (Remote Web bundle rebuild performance optimization, static analyzer false-positive regression fixes, Remote Web SVG tag hardening, and test suite metadata alignment)

## Summary

Extenra `v6.1.1` significantly accelerates in-app and CLI Remote Web bundle rebuilds using manifest-sealed pre-verified host AST hashes and static analyzer optimizations, while fixing static analysis truncation false positives that blocked multi-file addons from rebuilding into Remote Web bundles.

## Highlights

- **Much Faster Remote Web Bundle Rebuilds**: Host runtime builds now seal pre-verified host module AST digests inside the staged runtime manifest with fail-closed 5-way integrity checks, cutting host-only rebuilds by ~90% and addon-packed rebuilds by ~66% while keeping full cold verification on `--check` and on any tampering or mismatch.
- **Static Analyzer False-Positive Fixes for Multi-File Addons**: Resolved spurious truncation diagnostics (`EXA-LIMIT-FOLD-001` / `EXA-LIMIT-CALL-001`) that could fail Remote Web bundle rebuilds on legitimate addons using frozen lookup tables (`Object.freeze`) or nested helper calls, while preserving fail-closed blocking for objects with custom coercion hooks or bound dangerous sinks.
- **Stricter Static SVG Tag Resolution**: Hardened SVG icon cloning in the Remote Web bootstrapper to resolve allowed SVG tag names through an explicit static allowlist switch.

## Security

- **Fail-Closed Pre-Verified Host Hash Seal**: Pre-verified host AST hashes are loaded only after verifying safe no-follow paths, the canonical runtime manifest root digest, the live analyzer digest, the hash-list digest, and the active policy version/revision; any mismatch or `--check` invocation falls back to a full cold AST scan.
- **Preserved Static Analyzer Soundness**: Retained fail-closed depth limits for objects defining custom coercion methods (`toString`, `valueOf`, `Symbol.toPrimitive`), isolated read-only record cloning for dynamic computed getters, and bound-call sink forwarding checks.
- **Explicit Static SVG Element Allowlist**: Remote Web SVG icon cloning now maps permitted tag names strictly through static string literals before calling `createElementNS`.

## Changed

- **Remote Web Build & Static Analyzer Performance**:
  - Added sealed host module AST hash metadata to staged runtime builds (`dist/runtime/renderer/host-ast-verified-hashes.json`) verified against `build-manifest.json`.
  - Optimized static analyzer hot paths with immutable read-only empty singletons, memoized special-tag and bound-call slots, clone-on-write property map merging, lazy argument expansion for non-`.bind` calls, and mutation-invalidated pure helper return summaries.
- **Test Suite Tooling Alignment**:
  - Standardized automated test metadata across unit, conformance, security, CLI, UI, migration, and E2E suites using `@jaeseongs95/veridger-test-adapter` and separated single-kind test files.

## Fixed

- Fixed Remote Web bundle rebuild failures caused by spurious truncation overflow flags on plain frozen lookup objects and non-`.bind` nested call arguments during deep cross-module static analysis.
- Fixed an unsafe read-only record mutation path when evaluating dynamic computed object getters returning empty records.
- Fixed an analyzer check mismatch for `createElementNS` in the Remote Web SVG icon cloner by switching to static literal tag resolution.

## Upgrade & Compatibility

- **Runtime requirement**: Node.js `>= 24.0.0`, `AddonManifest.v4` (`schemaVersion: 4`).
- **Breaking Changes**: None. Fully compatible with `v6.1.0` addons, manifests, and `TestHarnessV1` / `AnalyzerPolicyV1` contracts.
- **In-app Host Self-Update**: Supported directly from `v6.0.x` and `v6.1.0`.
- **CLI Upgrade**: Run `npx -y @extenra/host@6.1.1 --upgrade` and reload the host application.
- **SDK Upgrade**: Update addon dev dependencies to `@extenra/sdk@6.1.1`.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v6.1.0...v6.1.1

---

# 한국어

[English](#extenra-v611-release-notes) | **한국어** · [릴리즈 목록](https://github.com/jaeseongs95/extenra/blob/v6.1.1/docs/releases/README.ko.md)

- **버전**: `6.1.1`
- **배포일**: `2026-12-29`
- **런타임 `buildSha8`**: `583ca5c1` (`79`개 파일)
- **호스트 라이브러리 (`antigravity-remote-host.lib.js`) SHA-256**: `819ff3c8360b9d55648c3ffc2da1ffa869aeeed06fd32295a738c801b173bb9b`
- **유형**: 패치 릴리즈 (원격 웹 번들 재빌드 고속화, 정적 분석기 오탐 회귀 수정, 원격 웹 SVG 태그 허용 목록 강화 및 테스트 메타데이터 어댑터 정렬)

## 핵심 요약

Extenra `v6.1.1`은 매니페스트 봉인 사전 검증 호스트 AST 해시와 정적 분석기 최적화를 통해 인앱·CLI 원격 웹 번들 재빌드 속도를 대폭 단축하고, 다중 파일 애드온의 원격 웹 번들 재빌드를 막던 정적 분석 오탐 회귀 결함을 수정한 패치 릴리즈입니다.

## 핵심 변경사항

- **원격 웹 번들 재빌드 대폭 고속화**: 스테이징 런타임 매니페스트에 5중 fail-closed 무결성 검증을 거치는 사전 검증 호스트 모듈 AST 해시를 봉인하여, `--check` 모드나 변조·불일치 시 전체 콜드 스캔을 유지하면서도 호스트 단독 빌드를 약 90%, 애드온 포함 빌드를 약 66% 단축했습니다.
- **다중 파일 애드온 재빌드 오탐 수정**: 동결 룩업 테이블(`Object.freeze`)이나 중첩 헬퍼 호출을 사용하는 정상 애드온의 원격 웹 번들 재빌드를 실패시키던 정적 분석 절단 오탐(`EXA-LIMIT-FOLD-001` / `EXA-LIMIT-CALL-001`)을 해소하면서, 실제 강제 변환 메서드를 가진 객체나 `.bind` 기반 위험 싱크에 대한 fail-closed 차단은 그대로 유지했습니다.
- **원격 웹 SVG 태그 정적 허용 목록 강화**: 원격 웹 부트스트래퍼의 SVG 아이콘 복제 경로에서 허용된 SVG 태그명을 명시적 정적 리터럴 분기로만 해석하도록 강화했습니다.

## 보안 강화

- **5중 fail-closed 사전 검증 호스트 해시 봉인**: 무추적 안전 경로, 런타임 매니페스트 루트 다이제스트, 실행 중 정적 분석기 해시, 해시 목록 파일 해시, 정책 버전·리비전이 모두 일치할 때만 사전 검증 해시를 사용하며, 불일치나 `--check` 호출 시 즉시 전체 콜드 AST 검증으로 폴백합니다.
- **정적 분석기 보안 건전성 유지**: 커스텀 강제 변환 메서드(`toString`, `valueOf`, `Symbol.toPrimitive`)를 정의한 객체의 깊이 제한 fail-closed 차단, 동적 계산 게터의 읽기 전용 레코드 안전 복제, `.bind` 호출 싱크 전달 검사를 모두 유지·보강했습니다.
- **명시적 정적 SVG 태그 허용 목록**: 원격 웹 SVG 아이콘 복제 시 `createElementNS` 호출에 정적 문자열 리터럴로 검증된 안전 SVG 태그만 전달합니다.

## 개선 및 변경

- **원격 웹 빌드 및 정적 분석기 성능 개선**:
  - 스테이징 런타임 빌드 산출물에 `build-manifest.json`으로 봉인된 호스트 모듈 사전 검증 해시(`dist/runtime/renderer/host-ast-verified-hashes.json`)를 추가했습니다.
  - 정적 분석기 핫 패스에 불변 읽기 전용 빈 싱글톤, 특수 태그·바인드 호출 메모이제이션, copy-on-write 속성 맵 병합, 비-`.bind` 호출의 인자 지연 평가 및 변이 시퀀스 기반 순수 헬퍼 요약 캐시를 적용했습니다.
- **테스트 스위트 도구 정렬**:
  - 단위·적합성·보안·CLI·UI·마이그레이션·E2E 전체 테스트 스위트를 공식 `@jaeseongs95/veridger-test-adapter` 어노테이션 체계로 통일하고 단일 종류 테스트 파일로 분리했습니다.

## 버그 수정

- 깊은 교차 모듈 정적 분석 중 강제 변환 메서드가 없는 일반 동결 룩업 객체와 비-`.bind` 중첩 호출 인자에 가짜 절단 플래그가 붙어 원격 웹 번들 재빌드가 실패하던 문제를 수정했습니다.
- 빈 레코드를 반환하는 동적 계산 객체 게터 평가 시 읽기 전용 레코드 싱글톤을 직접 변경하려던 경로를 안전 복제로 수정했습니다.
- 원격 웹 SVG 아이콘 복제기의 `createElementNS` 호출이 정적 허용 태그 리터럴을 직접 전달하도록 수정했습니다.

## 업그레이드 및 호환성 안내

- **런타임 요구사항**: Node.js `>= 24.0.0`, `AddonManifest.v4` (`schemaVersion: 4`).
- **호환성 변경(Breaking Changes)**: 없음. 기존 `v6.1.0` 애드온·매니페스트 및 `TestHarnessV1` / `AnalyzerPolicyV1` 계약과 100% 호환됩니다.
- **인앱 호스트 자가 업데이트**: `v6.0.x` 및 `v6.1.0`에서 바로 업데이트할 수 있습니다.
- **CLI 업그레이드**: `npx -y @extenra/host@6.1.1 --upgrade` 실행 후 호스트 앱을 다시 로드하세요.
- **SDK 업그레이드**: 애드온 개발 의존성을 `@extenra/sdk@6.1.1`로 업데이트하세요.
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v6.1.0...v6.1.1
