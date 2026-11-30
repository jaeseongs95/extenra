# Extenra v3.1.0 (2026-11-26)

Introduces the host-managed Unified Remote Host Bridge so Remote Web clients can pair once with Desktop and route `settingsBridge`, `configBridge`, and approved loopback requests across devices.

## Highlights
- Added an opt-in main-process Remote Host Bridge server (`127.0.0.1:19384`, disabled by default) authenticated with a 256-bit Bearer token and 1-line Pairing Code (`ag-bridge-v1:...`).
- Added unified Remote Host Bridge controls in Desktop Addon Manager and a dedicated `Host Bridge` tab in the Remote Web drawer.
- Fixed `userApprovedHttps` persistence and routing for Remote Web addons.

## What's Changed

### Security
- Enforced constant-time Bearer token verification, exact `Origin` CORS allowlisting, 512 KiB request body caps, and reserved `remote-bridge.json` storage (`0o600`, symlink-rejected).

### Added
- Added the Unified Remote Host Bridge for routing `settingsBridge`, `configBridge`, and approved `localLoopback` calls from Remote Web to Desktop.
- Added one-line pairing code configuration in Desktop Addon Manager and the Remote Web drawer.

### Fixed
- Fixed `userApprovedHttps` host evaluation on Remote Web.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.0.4...v3.1.0

---

# Extenra v3.1.0 (2026-11-26)

원격 웹 클라이언트가 데스크톱과 1회 페어링만으로 `settingsBridge`, `configBridge` 및 승인된 루프백 요청을 연동할 수 있는 통합 원격 호스트 브리지를 도입했습니다.

## 핵심 변경사항
- 256비트 Bearer 토큰과 1줄 페어링 코드(`ag-bridge-v1:...`)로 인증하는 기본 비활성 메인 프로세스 원격 호스트 브리지 서버(`127.0.0.1:19384`)를 추가했습니다.
- 데스크톱 애드온 관리자의 원격 호스트 브리지 제어 UI와 원격 웹 드로어의 `Host Bridge` 탭을 추가했습니다.
- 원격 웹 애드온의 `userApprovedHttps` 저장 및 라우팅 문제를 수정했습니다.

## 상세 변경 내역

### 보안 강화
- 상수시간 Bearer 토큰 검증, 정확 일치 `Origin` CORS 허용 목록, 512 KiB 본문 상한 및 예약 파일 `remote-bridge.json`(`0o600`, 심볼릭 링크 거부)을 강제했습니다.

### 신규 기능
- 원격 웹에서 데스크톱으로 `settingsBridge`, `configBridge`, 승인된 `localLoopback` 호출을 라우팅하는 통합 원격 호스트 브리지를 추가했습니다.
- 데스크톱 애드온 관리자와 원격 웹 드로어에 1줄 페어링 코드 설정 UI를 추가했습니다.

### 버그 수정
- 원격 웹에서의 `userApprovedHttps` 호스트 평가 오류를 수정했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.0.4...v3.1.0
