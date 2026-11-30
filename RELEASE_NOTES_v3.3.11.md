# Extenra v3.3.11 (2026-11-30)

This release adds immediate host MCP server list refresh after configuration writes and introduces a manual refresh API across Desktop, Remote Web, and `@extenra/sdk`.

## Highlights
- Saving MCP configuration through `configBridge.write()` now triggers an immediate host MCP server list refresh automatically.
- Added `ctx.configBridge.refresh(scopeId)` for manual or retry host refresh across Desktop, Remote Web, and `@extenra/sdk`.
- Applies cleanly via `extenra --upgrade` with no new ASAR patch required.

## Upgrading & Breaking Changes
- **Upgrade**: Run `extenra --upgrade` and restart the desktop host to enable automatic post-write refresh. No breaking changes.
- **Compatibility**: Fully backward-compatible with `AddonManifest` v2 and v3 plugins.

## What's Changed

### Added
- Added automatic post-write host refresh for declarative configuration scopes, returning `hostRefreshed` and `hostRefreshReason` metadata in `ctx.configBridge.write()` responses while keeping committed file writes intact even if best-effort refresh fails.
- Added `ctx.configBridge.refresh(scopeId)` across Desktop IPC, Remote Host Bridge, Remote Web adapters, and `@extenra/sdk` (including `createTestHost` `onConfigScopeRefresh` and TypeScript definitions).

### Changed
- Optimized desktop loader configuration serialization to keep the generated loader shim compact across Windows and Linux paths.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.10...v3.3.11

---

# Extenra v3.3.11 (2026-11-30)

이번 릴리즈는 MCP 설정 저장 직후 호스트의 MCP 서버 목록을 즉시 갱신하는 기능과 수동 갱신 API(`ctx.configBridge.refresh()`)를 Desktop, Remote Web, `@extenra/sdk` 전반에 추가합니다.

## 핵심 변경사항
- `configBridge.write()`로 MCP 설정을 저장하면 호스트의 MCP 서버 목록이 즉시 자동 갱신됩니다.
- 수동·재시도 갱신을 위한 `ctx.configBridge.refresh(scopeId)` API를 Desktop, Remote Web 및 `@extenra/sdk`에 추가했습니다.
- 신규 ASAR 패치 없이 `extenra --upgrade`만으로 즉시 적용됩니다.

## 업그레이드 안내 및 호환성 변경
- **업그레이드**: `extenra --upgrade` 실행 후 데스크톱 앱을 재시작하면 저장 후 즉시 갱신이 활성화됩니다. 호환성 깨짐(Breaking Change)은 없습니다.
- **호환성**: 기존 `AddonManifest` v2 및 v3 플러그인과 100% 호환됩니다.

## 상세 변경 내역

### 신규 기능
- 선언적 설정 스코프 저장 직후 호스트 자동 갱신을 지원하며, `ctx.configBridge.write()` 응답에 `hostRefreshed` 및 `hostRefreshReason` 상태 정보를 포함합니다(갱신 실패 시에도 파일 저장 성공 상태는 유지됩니다).
- Desktop IPC, Remote Host Bridge, 원격 웹 어댑터 및 `@extenra/sdk`(`createTestHost` `onConfigScopeRefresh` 옵션 및 TypeScript 타입 정의 포함)에 `ctx.configBridge.refresh(scopeId)`를 추가했습니다.

### 개선 및 변경
- Windows 및 Linux 경로 모두에서 데스크톱 로더 심이 간결한 크기를 유지하도록 설정 직렬화를 최적화했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `20` 이상 · Antigravity Desktop 및 Remote Web
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v3.3.10...v3.3.11
