# Extenra v3.3.1 (2026-11-26)

Fixes Desktop `uiSectionTargets` serialization in the loader shim and improves Customizations section-action DOM matching.

## Highlights
- Serialized `uiSectionTargets` into the Desktop loader shim so plugins using `ctx.ui.registerSectionAction` mount reliably on Desktop.
- Expanded section-header DOM matching to support collapsible non-heading label structures and deeper sibling action rows.

## What's Changed

### Fixed
- Fixed missing `uiSectionTargets` profile serialization on Desktop.
- Fixed section-action header discovery across collapsible button/span/summary label variants.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.0...v3.3.1

---

# Extenra v3.3.1 (2026-11-26)

데스크톱 로더 심의 `uiSectionTargets` 직렬화 누락을 수정하고 Customizations 섹션 액션 DOM 매칭 안정성을 개선했습니다.

## 핵심 변경사항
- `ctx.ui.registerSectionAction`을 사용하는 플러그인이 데스크톱에서 정상 마운트되도록 로더 심에 `uiSectionTargets` 직렬화를 반영했습니다.
- 접이식 비-헤딩 라벨 구조와 깊은 형제 액션 행까지 인식하도록 섹션 헤더 DOM 매칭을 확장했습니다.

## 상세 변경 내역

### 버그 수정
- 데스크톱 로더 심에서 `uiSectionTargets` 프로필 직렬화가 누락되던 문제를 수정했습니다.
- 접이식 button/span/summary 라벨 변형에서 섹션 액션 헤더를 찾지 못하던 문제를 수정했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.3.0...v3.3.1
