# Extenra v3.0.2 (2026-11-26)

Suppresses uninvited floating fallback statusbars on Desktop, anchors the Remote Web fallback statusbar to the bottom-right corner, and improves automatic light/dark theme detection.

## Highlights
- Suppressed floating fallback statusbars on Desktop so status items mount strictly in native status bar anchors.
- Anchored the Remote Web fallback statusbar to the bottom-right corner with safe-area insets.
- Improved `ctx.theme` light/dark detection using computed opaque page background luminance.

## What's Changed

### Changed
- Moved Remote Web fallback statusbar placement from bottom-left to bottom-right with safe-area inset support.
- Improved automatic theme mode detection by inspecting computed opaque background luminance.

### Fixed
- Prevented uninvited floating statusbar pills from appearing on Desktop surfaces.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.0.1...v3.0.2

---

# Extenra v3.0.2 (2026-11-26)

데스크톱의 불필요한 플로팅 폴백 상태바를 억제하고, 원격 웹 폴백 상태바를 우측 하단으로 이동하며, 자동 라이트/다크 테마 감지를 개선했습니다.

## 핵심 변경사항
- 데스크톱에서 상태 항목이 네이티브 상태바 앵커에만 표시되도록 플로팅 폴백 상태바 마운트를 억제했습니다.
- 원격 웹 폴백 상태바를 안전 영역 여백과 함께 우측 하단에 배치했습니다.
- 계산된 불투명 페이지 배경 휘도를 기반으로 `ctx.theme` 라이트/다크 감지를 개선했습니다.

## 상세 변경 내역

### 개선 및 변경
- 원격 웹 폴백 상태바 위치를 안전 영역 여백을 반영한 우측 하단으로 변경했습니다.
- 계산된 불투명 배경 휘도를 검사하도록 자동 테마 감지를 개선했습니다.

### 버그 수정
- 데스크톱 화면에서 원치 않는 플로팅 상태바 알약 UI가 표시되던 문제를 수정했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.0.1...v3.0.2
