# Extenra v3.5.0 (2026-12-01)

This release expands `AddonContextV3` across Desktop and Remote Web with first-class framework APIs for configuration backups, request cancellation, host-bridge awareness, lifecycle scheduling, Shadow DOM UI ergonomics, and cross-surface utilities derived from real plugin usage.

## Highlights
- Added configuration scope backup inspection and restoration (`ctx.configBridge.listBackups` and `restoreBackup`), scope metadata (`displayPath`, `supportsRefresh`, `supportsBackups`, `actions`), and sibling `plugin.json` metadata lookup.
- Added live `AbortSignal` network request cancellation (`ctx.net.fetch(..., { signal })`), synchronous pre-flight checks (`ctx.net.canFetch`), and non-enumerable `.text()` / `.json()` response helpers.
- Added `ctx.clipboard.writeText`, `ctx.files.exportText` / `importText`, `ctx.security.redactText`, `ctx.env.openExternal`, `ctx.env.getRemoteBridgeState` / `onRemoteBridgeChange`, `ctx.ui.openHostBridgeDialog`, and `ctx.secrets.onDidChange`.
- Expanded Tier-1/2/3 UI and lifecycle ergonomics with `'tabs'`, rich list items (`subtitle`, `badges`, `actions`), `anchorRect`, `surfaceMode`, idempotent `ui.mountCanvas` token syncing, subtle/surface `--ag-*` tokens, `dom.observeMutations` (`pauseWhile`, `ignoreHostOwned`), `dom.queryAnchor`, `services.onDidChange` / `whenReady`, and `lifecycle` visibility/timer helpers.

## What's Changed

### Security
- Added strict HTTPS-only external link validation without embedded userinfo for `ctx.env.openExternal` across Desktop and Remote Web.
- Enforced active-plugin IPC origin checks on new configuration backup, network request abort, external link, and clipboard channels.
- Added host-only service visibility (`visibility: 'host-only'`) so host-provided services remain hidden from sibling plugin enumeration and calls.

### Added
- **`ctx.configBridge` & Scope Metadata**: Added `listBackups(scopeId)` and `restoreBackup(scopeId, opts?)` across Desktop IPC and authenticated Remote Host Bridge, plus `displayPath`, `supportsRefresh`, `supportsBackups`, `actions`, and sibling `plugin.json` metadata (`item.meta`).
- **`ctx.net` & `ctx.secrets`**: Added `ctx.net.canFetch(url)`, real socket cancellation via `init.signal` (`AbortSignal`), `.text()`/`.json()` helpers on responses, and `ctx.secrets.onDidChange(cb)`.
- **`ctx.clipboard`, `ctx.files` & `ctx.security`**: Added `ctx.clipboard.writeText`, `ctx.files.exportText` / `importText`, and shared `ctx.security.redactText`.
- **`ctx.env` & `ctx.i18n`**: Added `env.hostVersion`, `env.capabilities.hasRemoteHostBridge` / `hasConfigBackups`, `env.getRemoteBridgeState()`, `env.onRemoteBridgeChange()`, `env.openExternal()`, `i18n.getLanguage()`, and `i18n.createTranslator()`.
- **`ctx.storage`, `ctx.services` & `ctx.lifecycle`**: Added `storage.has()`, `storage.getQuota()`, `storage.compareAndSet()`, `services.onDidChange()`, `services.whenReady()`, `lifecycle.isVisible`, `lifecycle.onVisibilityChange()`, `lifecycle.whenDomReady()`, managed timers (`setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`), and `lifecycle.createDisposableStore()`.
- **UI Schema, Overlays & `ctx.dom`**: Added Tier-2 `'tabs'` primitive (18 primitives total), `tooltip`, `inputMode`, `error`, rich `list` items (`subtitle`, `badges`, `actions[]`), `PlacementSpec.anchorRect`, `handle.surfaceMode` (`'inline-settings'`), rich `ui.confirm` options (`details`, `codeBlock`, `variant`), `ui.openHostBridgeDialog()`, `ui.hasSectionTarget()`, `surfaces`/`getLabel` filters on `registerStatusItem`/`registerSectionAction`, `getLabel`/`shortcut`/`update()` on `registerCommand`, subtle `--ag-*` tokens, `dom.getNoTranslateSelector()`, `dom.observeMutations()` (`pauseWhile`, `takeRecords`, `ignoreHostOwned`), and semantic `active-composer` / `conversation-view` anchors.
- **`@extenra/sdk`**: Added TypeScript definitions and `createTestHost()` support for all new v3.5.0 namespaces and configuration backup flows.

### Changed
- Made `ui.mountCanvas()` token `<style>` injection and theme change listeners idempotent when re-invoked on an existing Shadow DOM slot root.
- Skipped redundant Tier-2 `overlay.update()` DOM re-renders when the canonical tree and state signature are unchanged.

### Fixed
- Aligned delegated `host.statusbar` `update(patch)` forwarding and resolved missing internal `Set` prototype helper bindings in service registration.
- Handled VM contexts cleanly when browser `URL` globals are unavailable inside restricted test or file helpers.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Upgrading**: Run `addon-host --upgrade` on Desktop and rebuild Remote Web bundles with `addon-host --build-remote`.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.4.0...v3.5.0

---

# Extenra v3.5.0 (2026-12-01)

이번 릴리즈는 실제 플러그인에서 반복 구현되던 설정 백업, 네트워크 요청 취소, 호스트 브리지 상태 연동, 라이프사이클 타이머, Shadow DOM UI 도우미 및 공통 유틸리티를 데스크톱과 원격 웹 공통 `AddonContextV3` 정식 프레임워크 API로 확장합니다.

## 핵심 변경사항
- 설정 스코프 백업 목록 조회·복원(`ctx.configBridge.listBackups`, `restoreBackup`), 스코프 메타데이터(`displayPath`, `supportsRefresh`, `supportsBackups`, `actions`) 및 형제 `plugin.json` 메타데이터 연동을 추가했습니다.
- 실시간 `AbortSignal` 네트워크 요청 취소(`ctx.net.fetch(..., { signal })`), 동기 사전 허용 검사(`ctx.net.canFetch`), 응답 `.text()` / `.json()` 헬퍼를 추가했습니다.
- `ctx.clipboard.writeText`, `ctx.files.exportText` / `importText`, `ctx.security.redactText`, `ctx.env.openExternal`, `ctx.env.getRemoteBridgeState` / `onRemoteBridgeChange`, `ctx.ui.openHostBridgeDialog`, `ctx.secrets.onDidChange`를 추가했습니다.
- Tier-1/2/3 UI 및 라이프사이클 영역에 `'tabs'`, 리치 리스트 항목(`subtitle`, `badges`, `actions`), `anchorRect`, `surfaceMode`, 멱등 `ui.mountCanvas` 토큰 동기화, 서브틀 `--ag-*` 토큰, `dom.observeMutations`(`pauseWhile`, `ignoreHostOwned`), `dom.queryAnchor`, `services.onDidChange` / `whenReady`, `lifecycle` 가시성·타이머 API를 확장했습니다.

## 상세 변경 내역

### 보안 강화
- 데스크톱과 원격 웹에서 `ctx.env.openExternal` 호출 시 userinfo가 없는 `https:` 공개 링크만 허용하도록 검증을 강화했습니다.
- 신규 설정 백업, 네트워크 요청 중단, 외부 링크 열기 및 클립보드 IPC 채널에 활성 플러그인 바인딩 검증을 적용했습니다.
- 호스트 전용 서비스 가시성(`visibility: 'host-only'`)을 추가해 호스트 제공 서비스가 다른 플러그인의 열거 및 호출 대상에 노출되지 않도록 격리했습니다.

### 신규 기능
- **`ctx.configBridge` 및 스코프 메타데이터**: 데스크톱 IPC와 인증된 원격 호스트 브리지 전반에서 `listBackups(scopeId)` / `restoreBackup(scopeId, opts?)`, 스코프 메타데이터(`displayPath`, `supportsRefresh`, `supportsBackups`, `actions`), 형제 `plugin.json` 메타(`item.meta`) 제공을 추가했습니다.
- **`ctx.net` 및 `ctx.secrets`**: `ctx.net.canFetch(url)`, `init.signal`(`AbortSignal`) 기반 실제 소켓 요청 취소, 응답 `.text()` / `.json()` 헬퍼 및 `ctx.secrets.onDidChange(cb)`를 추가했습니다.
- **`ctx.clipboard`, `ctx.files` 및 `ctx.security`**: `ctx.clipboard.writeText`, `ctx.files.exportText` / `importText`, 공통 비밀 마스킹 도우미 `ctx.security.redactText`를 추가했습니다.
- **`ctx.env` 및 `ctx.i18n`**: `env.hostVersion`, `env.capabilities.hasRemoteHostBridge` / `hasConfigBackups`, `env.getRemoteBridgeState()`, `env.onRemoteBridgeChange()`, `env.openExternal()`, `i18n.getLanguage()`, `i18n.createTranslator()`를 추가했습니다.
- **`ctx.storage`, `ctx.services` 및 `ctx.lifecycle`**: `storage.has()`, `storage.getQuota()`, `storage.compareAndSet()`, `services.onDidChange()`, `services.whenReady()`, `lifecycle.isVisible`, `lifecycle.onVisibilityChange()`, `lifecycle.whenDomReady()`, 자동 정리 타이머(`setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`) 및 `lifecycle.createDisposableStore()`를 추가했습니다.
- **UI 스키마, 오버레이 및 `ctx.dom`**: Tier-2 `'tabs'` 프리미티브(총 18종), `tooltip`, `inputMode`, `error`, 리치 `list` 항목(`subtitle`, `badges`, `actions[]`), `PlacementSpec.anchorRect`, `handle.surfaceMode`(`'inline-settings'`), 리치 `ui.confirm`(`details`, `codeBlock`, `variant`), `ui.openHostBridgeDialog()`, `ui.hasSectionTarget()`, `registerStatusItem`/`registerSectionAction`의 `surfaces`·`getLabel` 필터, `registerCommand`의 `getLabel`·`shortcut`·`update()`, 서브틀 `--ag-*` 토큰, `dom.getNoTranslateSelector()`, `dom.observeMutations()`(`pauseWhile`, `takeRecords`, `ignoreHostOwned`), 시맨틱 `active-composer` / `conversation-view` 앵커를 추가했습니다.
- **`@extenra/sdk`**: 신규 v3.5.0 전체 네임스페이스 및 설정 백업 흐름에 대한 TypeScript 타입 정의와 `createTestHost()` 지원을 추가했습니다.

### 개선 및 변경
- 동일 Shadow DOM 슬롯 루트에 `ui.mountCanvas()`를 반복 호출해도 `<style data-addon-host-tokens="1">` 삽입과 테마 변경 리스너가 중복 누적되지 않고 멱등하게 동작하도록 개선했습니다.
- Tier-2 `overlay.update()`에서 정규 트리·상태 시그니처가 동일할 경우 불필요한 DOM 재렌더링을 건너뛰도록 최적화했습니다.

### 버그 수정
- 위임된 `host.statusbar` 핸들의 `update(patch)` 인자 전달을 정렬하고 서비스 버스 내부 `Set` 프로토타입 바인딩 누락을 수정했습니다.
- 브라우저 `URL` 전역 객체가 없는 VM·제한 환경에서도 파일·링크 도우미가 안전하게 동작하도록 보완했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **업그레이드 안내**: 데스크톱에서는 `addon-host --upgrade`를 실행하고, 원격 웹 번들은 `addon-host --build-remote`로 갱신하세요.
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.4.0...v3.5.0
