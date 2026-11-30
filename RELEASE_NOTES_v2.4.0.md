# Extenra v2.4.0 (2026-11-24)

Adds a vendor-neutral Per-Surface Content Bounds & Center-Point API so modals and overlays align accurately to the active workspace pane on both Desktop and Remote Web.

## Highlights
- Added surface geometry queries (`getSurfaceBounds`) calculating active content area excluding host sidebars and chrome.
- Integrated surface-aware centering into the modal portal across Desktop and Remote Web.
- 100% backward-compatible with `v2.0.0`–`v2.3.0` plugins and requires zero host bundle re-patching.

## What's Changed

### Added
- Added declarative `uiSurfaces` configuration in host profiles and runtime surface bounds computation.
- Added surface-relative centering support for plugin modals and popovers.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v2.3.0...v2.4.0

---

# Extenra v2.4.0 (2026-11-24)

데스크톱과 원격 웹 모두에서 모달과 오버레이가 활성 작업 영역에 정확히 정렬되도록 벤더 중립 표면 영역·중심점 API를 추가했습니다.

## 핵심 변경사항
- 호스트 사이드바와 크롬 영역을 제외한 활성 콘텐츠 영역을 계산하는 표면 기하 API(`getSurfaceBounds`)를 추가했습니다.
- 데스크톱과 원격 웹 전반의 모달 포털에 표면 기준 중앙 정렬을 통합했습니다.
- `v2.0.0`~`v2.3.0` 플러그인과 100% 호환되며 호스트 번들 재패치가 필요하지 않습니다.

## 상세 변경 내역

### 신규 기능
- 호스트 프로필의 선언적 `uiSurfaces` 설정과 런타임 표면 영역 계산 기능을 추가했습니다.
- 플러그인 모달 및 팝오버의 표면 기준 중앙 배치 지원을 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v2.3.0...v2.4.0
