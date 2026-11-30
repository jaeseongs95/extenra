# Extenra v3.0.4 (2026-11-26)

Fixes modal viewport height clamping, internal scrolling in tall declarative dialogs, and automatic modal recentering when dynamic content resizes.

## Highlights
- Propagated `max-height` cleanly through modal dialogs so tall forms scroll smoothly inside the modal body while keeping headers fixed.
- Added re-entrancy-safe `ResizeObserver` recentering so modals stay centered after asynchronous content mounts.
- Applied consistent clamped widths on `surface-center` overlays.

## What's Changed

### Fixed
- Fixed broken `max-height` propagation across modal dialogs and Shadow DOM wrappers that could clip tall content.
- Fixed modal off-center drift after late content mount or dynamic height changes.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.0.3...v3.0.4

---

# Extenra v3.0.4 (2026-11-26)

모달 뷰포트 높이 제한, 긴 선언적 다이얼로그의 내부 스크롤 및 동적 콘텐츠 크기 변화 시 자동 중앙 재정렬을 수정했습니다.

## 핵심 변경사항
- 긴 폼에서 헤더가 고정된 채 본문만 부드럽게 스크롤되도록 모달 다이얼로그의 `max-height` 상속을 수정했습니다.
- 비동기 콘텐츠가 늦게 마운트되더라도 모달이 중앙을 유지하도록 재진입 안전 `ResizeObserver` 재정렬을 추가했습니다.
- `surface-center` 오버레이에 일관된 최대 너비 클램핑을 적용했습니다.

## 상세 변경 내역

### 버그 수정
- 모달 다이얼로그와 Shadow DOM 래퍼 간 `max-height` 전달이 끊겨 긴 콘텐츠가 잘리던 문제를 수정했습니다.
- 지연 마운트나 동적 높이 변경 후 모달 중앙 정렬이 어긋나던 문제를 수정했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.0.3...v3.0.4
