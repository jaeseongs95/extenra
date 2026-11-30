# Extenra v3.3.8 (2026-11-30)

This release adds persistent desktop host language preferences across application restarts and synchronizes locale changes across windows.

## Highlights
- Host UI language preference (`KO` / `EN`) now persists reliably across desktop restarts even when the host runs on ephemeral loopback ports.
- Language changes synchronize automatically across open desktop windows without visual flicker.

## What's Changed

### Added
- Added host-managed preference storage for the desktop UI language setting so the selected locale is restored immediately on startup.
- Added automatic one-time migration from existing browser storage preferences while preserving standard storage support on Remote Web.

### Changed
- Synchronized host locale updates across peer desktop windows in real time without redundant disk writes.

### Fixed
- Fixed an issue where switching the Addon Manager language (`KO` / `EN`) reverted to the default locale after restarting desktop apps that use dynamic local ports.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.7...v3.3.8

---

# Extenra v3.3.8 (2026-11-30)

이번 릴리즈는 데스크톱 앱 재시작 이후에도 호스트 언어 설정이 유지되도록 영구 저장 기능을 추가하고 다중 창 간 언어 동기화를 지원합니다.

## 핵심 변경사항
- 동적 로컬 포트를 사용하는 데스크톱 환경에서도 호스트 UI 언어 설정(`KO` / `EN`)이 재시작 후 안정적으로 유지됩니다.
- 열려 있는 여러 데스크톱 창 간에 언어 변경이 깜빡임 없이 즉시 동기화됩니다.

## 상세 변경 내역

### 신규 기능
- 데스크톱 호스트 전용 설정 저장소를 추가하여 앱 시작 시 선택한 언어가 즉시 복원되도록 했습니다.
- 기존 저장소 언어 설정을 1회 자동 이관하며, 원격 웹 환경에서는 기존 브라우저 저장소 연동을 그대로 유지합니다.

### 개선 및 변경
- 여러 데스크톱 창 간 언어 변경 사항이 불필요한 중복 쓰기 없이 실시간으로 반영되도록 개선했습니다.

### 버그 수정
- 동적 로컬 포트를 사용하는 데스크톱 앱을 재시작할 때 애드온 관리 화면의 언어 설정(`KO` / `EN`)이 기본값으로 초기화되던 문제를 수정했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `20` 이상 · Antigravity Desktop 및 Remote Web
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v3.3.7...v3.3.8
