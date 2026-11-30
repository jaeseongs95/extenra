# Extenra v2.1.0 (2026-11-23)

Adds a declarative, unidirectional read-only Host Settings File Bridge (`settingsBridge`) for trusted `AddonManifest.v2` plugins without requiring a host bundle re-patch.

## Highlights
- Introduced declarative `settingsBridge` support (`fileName`, `maxBytes`) for trusted plugins with SHA-256 approval.
- Added real-time main-process file watching with SHA-256 deduplication and frozen snapshot pushes into World `998`.
- Zero host bundle re-patch required; upgrade cleanly with `addon-host --upgrade`.

## What's Changed

### Security
- Restricted `settingsBridge` strictly to `trusted` SHA-256-approved plugins and blocked reserved host filenames, path traversal, and symlinks.
- Enforced host-token verification and deep-frozen snapshots on renderer settings updates.

### Added
- Added `settingsBridge` schema fields (`maxBytes` 1 KiB–256 KiB, default 64 KiB) and unique per-plugin filename collision detection.
- Added reactive renderer subscription APIs with automatic teardown on plugin disposal.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v2.0.0...v2.1.0

---

# Extenra v2.1.0 (2026-11-23)

호스트 번들 재패치 없이 신뢰된 `AddonManifest.v2` 플러그인을 위한 선언적 단방향 읽기 전용 설정 파일 브리지(`settingsBridge`)를 추가했습니다.

## 핵심 변경사항
- SHA-256 승인을 거친 신뢰 플러그인용 선언적 `settingsBridge`(`fileName`, `maxBytes`) 계약을 추가했습니다.
- SHA-256 중복 제거와 World `998` 동결 스냅샷 푸시를 지원하는 메인 프로세스 실시간 파일 감시기를 구현했습니다.
- 호스트 번들 재패치 없이 `addon-host --upgrade`만으로 업그레이드할 수 있습니다.

## 상세 변경 내역

### 보안 강화
- `settingsBridge`를 SHA-256 승인을 받은 `trusted` 플러그인으로만 제한하고 예약 호스트 파일명, 경로 탈출 및 심볼릭 링크를 차단했습니다.
- 렌더러 설정 스냅샷 전달 시 호스트 토큰 검증과 깊은 동결(deep-freeze) 보호를 적용했습니다.

### 신규 기능
- `settingsBridge` 스키마 필드(`maxBytes` 1 KiB~256 KiB, 기본 64 KiB) 및 플러그인 간 파일명 충돌 감지를 추가했습니다.
- 플러그인 해제 시 자동 정리되는 반응형 렌더러 설정 구독 API를 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v2.0.0...v2.1.0
