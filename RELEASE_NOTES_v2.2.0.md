# Extenra v2.2.0 (2026-11-23)

Introduces bi-directional `settingsBridge.saveSettings()` persistence for trusted plugins, centered modal portal positioning, and runtime reliability hardening.

## Highlights
- Enabled trusted plugins declaring `settingsBridge` to persist validated JSON settings atomically through the main process.
- Added centered modal positioning and backdrop alignment support in the modal portal.
- Zero host bundle re-patch required over `v2.1.0`.

## What's Changed

### Security
- Enforced per-window trusted plugin binding, host data directory confinement, symlink checks, and payload size validation on `saveSettings()` writes.
- Hardened modal portal and sibling shadow-root lifecycle isolation.

### Added
- Added bi-directional `saveSettings()` IPC persistence with automatic snapshot broadcast to open windows.
- Added centered modal layout support with LIFO Escape and focus restoration.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v2.1.0...v2.2.0

---

# Extenra v2.2.0 (2026-11-23)

신뢰 플러그인을 위한 양방향 `settingsBridge.saveSettings()` 영구 저장, 중앙 정렬 모달 포털 배치 및 런타임 안정성 강화를 제공합니다.

## 핵심 변경사항
- `settingsBridge`를 선언한 신뢰 플러그인이 메인 프로세스를 통해 검증된 JSON 설정을 원자적으로 저장할 수 있게 했습니다.
- 모달 포털의 중앙 정렬 배치 및 배경 정렬 지원을 추가했습니다.
- `v2.1.0` 대비 호스트 번들 재패치 없이 업그레이드할 수 있습니다.

## 상세 변경 내역

### 보안 강화
- `saveSettings()` 쓰기 시 창별 신뢰 플러그인 바인딩, 호스트 데이터 디렉터리 격리, 심볼릭 링크 차단 및 크기 검증을 강제했습니다.
- 모달 포털과 형제 Shadow Root 간 생명주기 격리를 강화했습니다.

### 신규 기능
- 열린 창으로 스냅샷을 자동 브로드캐스트하는 양방향 `saveSettings()` IPC 영구 저장을 추가했습니다.
- LIFO Escape 처리와 포커스 복원을 포함한 중앙 정렬 모달 배치를 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v2.1.0...v2.2.0
