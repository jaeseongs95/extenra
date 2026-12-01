# Extenra v2.5.0 (2026-11-24)

Introduces the built-in Desktop Settings `Addon Manager` (`애드온 관리`) UI and persistent per-addon Remote Web visibility controls.

## Highlights
- Added a host-owned Shadow DOM `Addon Manager` tab inside Desktop Settings displaying live addon status, trust approval state, and capabilities.
- Added per-addon `Show on Remote Web` toggles persisted atomically in `remote-preferences.json`.
- Integrated Remote Web bundle status diagnostics directly into the Settings panel.

## What's Changed

### Security
- Enforced symlink rejection, safe JSON parsing, and host-owned IPC boundaries on `remote-preferences.json` updates.

### Added
- Added the built-in Desktop Settings Addon Manager panel with bilingual EN/KO labels and live refresh.
- Added `--remote-prefs` support in `--build-remote` to respect per-addon Remote Web visibility settings.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v2.4.0...v2.5.0

---

# Extenra v2.5.0 (2026-11-24)

데스크톱 설정 내장 `Addon Manager`(`애드온 관리`) UI와 애드온별 원격 웹 표시 여부 영구 제어 기능을 도입했습니다.

## 핵심 변경사항
- 실행 상태, 신뢰 승인 여부 및 선언 역량을 실시간으로 표시하는 호스트 소유 Shadow DOM `애드온 관리` 탭을 데스크톱 설정에 추가했습니다.
- `remote-preferences.json`에 원자적으로 저장되는 애드온별 `원격 웹 표시` 토글을 추가했습니다.
- 설정 패널에서 원격 웹 번들 상태를 바로 확인할 수 있도록 통합했습니다.

## 상세 변경 내역

### 보안 강화
- `remote-preferences.json` 갱신 시 심볼릭 링크 차단, 안전한 JSON 파싱 및 호스트 소유 IPC 경계를 적용했습니다.

### 신규 기능
- 영문·한국어 라벨과 실시간 새로고침을 지원하는 내장 데스크톱 설정 애드온 관리 패널을 추가했습니다.
- 애드온별 원격 웹 표시 설정을 반영하는 `--build-remote`의 `--remote-prefs` 옵션을 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v2.4.0...v2.5.0
