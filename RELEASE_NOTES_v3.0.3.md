# Extenra v3.0.3 (2026-11-26)

Renders `ctx.ui.registerSettingsPage` plugins inline inside the native Desktop Settings right pane instead of opening a separate modal overlay.

## Highlights
- Mounted v3 plugin settings pages directly inside the Desktop Settings right content pane alongside native tabs and Addon Manager.
- Supported both Tier-2 declarative schema pages (with live in-place updates) and Tier-3 canvas settings pages.
- Preserved clean tab switching and native content restoration when leaving a plugin settings page.

## What's Changed

### Added
- Added inline Desktop Settings pane rendering for `ctx.ui.registerSettingsPage` across both Tier-2 declarative forms and Tier-3 canvases.

### Fixed
- Fixed tab-switching cleanup so closing a plugin settings page invokes `onClose()` and restores native Settings content.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.0.2...v3.0.3

---

# Extenra v3.0.3 (2026-11-26)

`ctx.ui.registerSettingsPage` 플러그인 설정 페이지를 별도 모달 대신 데스크톱 설정 우측 패널 내부에 인라인으로 렌더링하도록 개선했습니다.

## 핵심 변경사항
- v3 플러그인 설정 페이지를 네이티브 탭 및 애드온 관리자와 함께 데스크톱 설정 우측 콘텐츠 영역에 인라인 마운트했습니다.
- Tier-2 선언적 스키마 페이지(실시간 부분 갱신 포함)와 Tier-3 캔버스 설정 페이지를 모두 지원합니다.
- 플러그인 설정 페이지를 벗어날 때 네이티브 설정 탭과 콘텐츠가 깔끔하게 복원되도록 처리했습니다.

## 상세 변경 내역

### 신규 기능
- Tier-2 선언적 폼과 Tier-3 캔버스를 모두 지원하는 `ctx.ui.registerSettingsPage` 데스크톱 인라인 설정 패널 렌더링을 추가했습니다.

### 버그 수정
- 플러그인 설정 페이지 전환 시 `onClose()`가 호출되고 네이티브 설정 콘텐츠가 정상 복원되도록 수정했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.0.2...v3.0.3
