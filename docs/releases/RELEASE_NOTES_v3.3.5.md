# Extenra v3.3.5 (2026-11-30)

Fixes section-action button click loss caused by repeated observer rebuilds and expands cross-platform automated test verification.

## Highlights
- Replaced destructive section-action button teardown with in-place reconciliation and self-mutation filtering so clicks never drop.
- Verified Antigravity 2.36.0 compatibility and expanded automated unit and E2E test suites.

## What's Changed

### Changed
- Expanded cross-platform automated test coverage across core, desktop, and remote-web subsystems.

### Fixed
- Fixed a bug where section-action buttons could lose clicks when the host UI re-rendered during observer synchronization.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.4...v3.3.5

---

# Extenra v3.3.5 (2026-11-30)

반복적인 옵저버 재구성으로 인한 섹션 액션 버튼 클릭 유실 문제를 수정하고 크로스 플랫폼 자동 테스트 검증을 확대했습니다.

## 핵심 변경사항
- 섹션 액션 버튼의 불필요한 DOM 재생성을 제자리(in-place) 갱신과 자기 변형 필터링으로 교체해 클릭 유실을 해결했습니다.
- Antigravity 2.36.0 호환성을 검증하고 자동화 단위·E2E 테스트 스위트를 확대했습니다.

## 상세 변경 내역

### 개선 및 변경
- 코어, 데스크톱, 원격 웹 하위 시스템 전반의 크로스 플랫폼 자동 테스트 검증을 확대했습니다.

### 버그 수정
- 옵저버 동기화 중 호스트 UI가 다시 그려질 때 섹션 액션 버튼 클릭이 유실되던 버그를 수정했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.3.4...v3.3.5
