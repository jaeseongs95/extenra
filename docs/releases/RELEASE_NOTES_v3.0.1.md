# Extenra v3.0.1 (2026-11-26)

Polishes `AddonContextV3` with capability-gated `ctx.settingsBridge`, Desktop Settings sidebar integration for `registerSettingsPage`, an independent KO/EN language switch, and Remote Web user-approved HTTPS consent.

## Highlights
- Exposed capability-gated `ctx.settingsBridge` on `AddonContextV3` with automatic listener cleanup on dispose.
- Wired `ctx.ui.registerSettingsPage` directly into the Desktop Settings sidebar and Addon Manager cards.
- Added an independent KO/EN language switch in Addon Manager and user-approved HTTPS host consent in the Remote Web drawer.

## What's Changed

### Added
- Added `ctx.settingsBridge` (`getSettings`, `onSettingsChange`, `saveSettings`) to `AddonContextV3` for approved trusted plugins.
- Added automatic Desktop Settings sidebar mounting for v3 plugin settings pages and an independent KO/EN switch in Addon Manager.
- Added dynamic loopback port resolution and user-approved HTTPS host management in the Remote Web drawer.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.0.0...v3.0.1

---

# Extenra v3.0.1 (2026-11-26)

역량 제한 `ctx.settingsBridge`, `registerSettingsPage` 데스크톱 설정 사이드바 연동, 독립 KO/EN 언어 전환 및 원격 웹 사용자 승인 HTTPS 동의 기능을 추가한 패치 릴리즈입니다.

## 핵심 변경사항
- `AddonContextV3`에 해제 시 리스너를 자동 정리하는 역량 제한 `ctx.settingsBridge`를 노출했습니다.
- `ctx.ui.registerSettingsPage`를 데스크톱 설정 좌측 사이드바 및 애드온 관리 카드에 직접 연동했습니다.
- 애드온 관리자의 독립 KO/EN 언어 전환과 원격 웹 드로어의 사용자 승인 HTTPS 호스트 동의 기능을 추가했습니다.

## 상세 변경 내역

### 신규 기능
- 승인된 신뢰 플러그인을 위해 `AddonContextV3`에 `ctx.settingsBridge`(`getSettings`, `onSettingsChange`, `saveSettings`)를 추가했습니다.
- v3 플러그인 설정 페이지의 데스크톱 설정 사이드바 자동 마운트와 애드온 관리자의 독립 KO/EN 전환기를 추가했습니다.
- 동적 루프백 포트 해석 및 원격 웹 드로어의 사용자 승인 HTTPS 호스트 관리 기능을 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.0.0...v3.0.1
