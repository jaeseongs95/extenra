# Extenra v3.3.12 (2026-11-30)

This release introduces declarative Main-Process scope actions (`ctx.configBridge.invokeAction()`), enabling authorized plugins to query MCP server authentication status and manage OAuth sign-in flows cleanly across Desktop and Remote Web.

## Highlights
- Added `ctx.configBridge.invokeAction(scopeId, actionId, payload?)` with strict permission enforcement across Desktop, Remote Web, and `@extenra/sdk`.
- Enabled MCP server authentication state inspection and OAuth sign-in, completion, and disconnect flows on `antigravity:mcp-config`.
- Kept external browser handling isolated on Desktop while returning validated sign-in URLs cleanly for Remote Web clients.

## Upgrading & Breaking Changes
- **Upgrade**: Run `extenra --upgrade` and restart the desktop host. Remote Web userscript authors pinning `antigravity-remote-host.lib.js` should update their `@require` URL and SHA-256 checksum to `v3.3.12`.
- **Compatibility**: Fully backward-compatible with existing `AddonManifest` v2 and v3 plugins.

## What's Changed

### Added
- Added declarative Main-Process scope actions (`ctx.configBridge.invokeAction(scopeId, actionId, payload?)`) with per-scope allowlists and read/write permission checks.
- Added `get-states`, `start-oauth`, `complete-oauth`, and `disconnect-oauth` actions for `antigravity:mcp-config`, returning redacted server authentication states and refreshing MCP servers automatically after OAuth changes.
- Added `@extenra/sdk` support (`createTestHost` `onConfigScopeAction` handler and TypeScript definitions) and Remote Host Bridge parity.

### Changed
- Improved loader serialization efficiency to preserve the compact desktop loader budget across Windows and Linux.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Remote Host Library Asset (`v3.3.12`)**: `antigravity-remote-host.lib.js` (`sha256: f673d92d3a5e40a16dc1388225e92e859c9e729fa0a8d4f860fc7ab8669d0882`)
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.11...v3.3.12

---

# Extenra v3.3.12 (2026-11-30)

이번 릴리즈는 선언적 메인 프로세스 스코프 액션(`ctx.configBridge.invokeAction()`)을 도입하여, 권한이 부여된 플러그인이 Desktop과 Remote Web 모두에서 MCP 서버 인증 상태 조회 및 OAuth 인증 흐름을 안전하게 처리할 수 있도록 지원합니다.

## 핵심 변경사항
- 권한 검사가 적용된 `ctx.configBridge.invokeAction(scopeId, actionId, payload?)` API를 Desktop, Remote Web 및 `@extenra/sdk`에 추가했습니다.
- `antigravity:mcp-config` 스코프에서 MCP 서버 인증 상태 조회 및 OAuth 로그인 시작·완료·연결 해제 흐름을 지원합니다.
- 데스크톱에서는 호스트 외부 브라우저 실행을 격리 처리하고, 원격 웹에서는 검증된 인증 URL을 클라이언트로 안전하게 반환합니다.

## 업그레이드 안내 및 호환성 변경
- **업그레이드**: `extenra --upgrade` 실행 후 데스크톱 앱을 재시작하세요. 원격 웹 유저스크립트에서 `antigravity-remote-host.lib.js`를 고정 사용하는 경우 `@require` 주소와 SHA-256 체크섬을 `v3.3.12`로 갱신하세요.
- **호환성**: 기존 `AddonManifest` v2 및 v3 플러그인과 100% 호환됩니다.

## 상세 변경 내역

### 신규 기능
- 스코프별 허용 액션 목록과 읽기/쓰기 권한 교집합을 강제하는 메인 프로세스 선언적 스코프 액션(`ctx.configBridge.invokeAction()`)을 추가했습니다.
- `antigravity:mcp-config`에 `get-states`, `start-oauth`, `complete-oauth`, `disconnect-oauth` 액션을 추가하여 민감 정보가 마스킹된 인증 상태를 제공하고 OAuth 변경 후 MCP 서버 목록을 자동 갱신합니다.
- `@extenra/sdk`(`createTestHost` `onConfigScopeAction` 및 TypeScript 타입 정의)와 Remote Host Bridge 연동을 추가했습니다.

### 개선 및 변경
- Windows 및 Linux 환경 모두에서 데스크톱 로더 크기를 간결하게 유지하도록 스코프 직렬화를 최적화했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `20` 이상 · Antigravity Desktop 및 Remote Web
- **원격 호스트 라이브러리 에셋 (`v3.3.12`)**: `antigravity-remote-host.lib.js` (`sha256: f673d92d3a5e40a16dc1388225e92e859c9e729fa0a8d4f860fc7ab8669d0882`)
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v3.3.11...v3.3.12
