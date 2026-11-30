# Extenra v3.3.2 (2026-11-27)

Adds a unified `[한국어 | EN]` locale switch to Settings Page headers and supports dynamic page titles (`getTitle` and `handle.setTitle`).

## Highlights
- Added a consistent `[한국어 | EN]` locale switch in Desktop inline and modal/Remote Web Settings Page headers that synchronizes the global host locale immediately.
- Added `SettingsPageSpec.getTitle` and `OverlayHandle.setTitle` for dynamic locale-aware titles.
- Supported per-page `showLocaleSwitch` opt-out and custom overlay opt-in.

## What's Changed

### Added
- Added the unified Settings Page header locale switch synchronized across Addon Manager, sidebar tabs, and plugins.
- Added `getTitle` and `handle.setTitle` for reactive page and overlay titles.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.1...v3.3.2

---

# Extenra v3.3.2 (2026-11-27)

설정 페이지 헤더에 통합 `[한국어 | EN]` 언어 전환기를 추가하고 동적 페이지 제목(`getTitle`, `handle.setTitle`)을 지원합니다.

## 핵심 변경사항
- 데스크톱 인라인 및 모달·원격 웹 설정 페이지 헤더에 전역 호스트 언어를 즉시 동기화하는 통합 `[한국어 | EN]` 전환기를 추가했습니다.
- 언어 변경에 따라 제목을 동적으로 갱신하는 `SettingsPageSpec.getTitle`과 `OverlayHandle.setTitle`을 추가했습니다.
- 페이지별 `showLocaleSwitch` 비활성화 및 커스텀 오버레이 활성화를 지원합니다.

## 상세 변경 내역

### 신규 기능
- 애드온 관리자, 사이드바 탭 및 플러그인 간 즉시 동기화되는 통합 설정 페이지 헤더 언어 전환기를 추가했습니다.
- 반응형 페이지·오버레이 제목 갱신을 위한 `getTitle` 및 `handle.setTitle`을 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.3.1...v3.3.2
