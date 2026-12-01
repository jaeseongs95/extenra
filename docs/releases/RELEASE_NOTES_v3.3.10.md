# Extenra v3.3.10 (2026-11-30)

This release further strengthens asynchronous execution isolation in the renderer runtime, introduces a zero-dependency manifest schema validator, and enhances end-to-end verification quality. Upgrading from earlier versions is recommended.

## Highlights
- Strengthened asynchronous execution and isolation boundaries across the renderer runtime.
- Replaced generated manifest schema code with a lightweight, zero-dependency Draft-07 JSON Schema validator.
- Expanded real-browser end-to-end verification for isolated UI dialogs and remote web bundles.

## What's Changed

### Security
- Hardened asynchronous value inspection and promise handling in the renderer runtime so plugin isolation boundaries remain intact against untrusted or customized asynchronous objects. Users on versions prior to `v3.3.10` are advised to upgrade.

### Changed
- Replaced pre-generated schema validation code with a clean, zero-dependency JSON Schema Draft-07 validator verified for full compatibility across `AddonManifest` v1, v2, and v3.
- Streamlined repository structure and static quality checks with cleaner test organization and real-browser UI verification.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.9...v3.3.10

---

# Extenra v3.3.10 (2026-11-30)

이번 릴리즈는 렌더러 런타임의 비동기 실행 격리를 한층 강화하고, 무의존성 매니페스트 스키마 검증기를 도입하며, 실브라우저 E2E 검증 품질을 개선합니다. 이전 버전 사용자는 업그레이드를 권장합니다.

## 핵심 변경사항
- 렌더러 런타임의 비동기 실행 및 격리 경계를 한층 강화했습니다.
- 자동 생성되던 매니페스트 스키마 코드를 가볍고 의존성이 없는 Draft-07 JSON Schema 검증기로 대체했습니다.
- 격리된 UI 대화상자 및 원격 웹 번들에 대한 실브라우저 E2E 검증을 확대했습니다.

## 상세 변경 내역

### 보안 강화
- 렌더러 런타임의 비동기 값 검증 및 프로미스 처리를 강화하여 신뢰할 수 없거나 변형된 비동기 객체가 전달되더라도 플러그인 격리 경계가 유지되도록 개선했습니다. `v3.3.10` 미만 버전을 사용 중인 경우 업그레이드를 권장합니다.

### 개선 및 변경
- 기존 자동 생성 스키마 검증 코드를 무의존성 JSON Schema Draft-07 검증기로 교체했으며, `AddonManifest` v1/v2/v3 전반의 호환성을 검증했습니다.
- 저장소 구조와 정적 품질 검사 체계를 정비하고 실브라우저 UI 기반 검증을 보강했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `20` 이상 · Antigravity Desktop 및 Remote Web
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v3.3.9...v3.3.10
