# Extenra v3.4.0 (2026-12-01)

This release introduces host-file-backed durable `ctx.storage` persistence that survives Desktop random-port restarts and completes the ergonomic `ctx.settingsBridge` short-alias contract (`.get()`, `.onChange()`, `.save()`).

## Highlights
- Added host-owned durable plugin KV storage (`HOST_DATA_DIR/plugin-storage/<pluginId>.json`) on Desktop and isolated extension/userscript storage on Remote Web so plugin settings never reset across random-port restarts.
- Added `ctx.storage.getAll()`, `ctx.storage.setMany()`, and `ctx.storage.getPersistenceMode()` to `AddonContextV3` and `@extenra/sdk` TypeScript definitions.
- Added `.get()` and `.onChange()` aliases to `ctx.settingsBridge` alongside `.save()`, ensuring seamless compatibility with v3 plugins using the short-form bridge API.

## What's Changed

### Security
- Enforced strict per-plugin active IPC binding, `PLUGIN_ID` validation, symlink/junction rejection, prototype-safe JSON parsing, and per-plugin byte quotas on Desktop host-file plugin storage.

### Added
- Added Desktop Main-process host-file storage (`HOST_DATA_DIR/plugin-storage/<pluginId>.json`) with atomic writes (`0o600`), TTL pruning, and pre-injection snapshot hydration for all active `restricted` and `trusted` plugins.
- Added `ctx.storage.getAll()`, `ctx.storage.setMany(entries, opts?)`, and `ctx.storage.getPersistenceMode()` (`'host-file' | 'gm-storage' | 'extension-storage' | 'local-storage' | 'memory'`).
- Added Remote Web `ctx.storage` hydration and persistence backed by isolated `GM_*` or `chrome.storage.local` storage.

### Fixed
- Added missing `ctx.settingsBridge.get()` and `ctx.settingsBridge.onChange()` short aliases so trusted v3 plugins checking `settingsBridge.get && settingsBridge.save` bind directly to the native host settings file instead of falling back to origin-bound `localStorage`.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Upgrading**: Run `addon-host --upgrade` on Desktop (no host bundle re-patch required) and refresh Remote Web bundles with `addon-host --build-remote`.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.15...v3.4.0

---

# Extenra v3.4.0 (2026-12-01)

이번 릴리즈는 데스크톱 랜덤 포트 재시작 이후에도 설정이 유지되는 호스트 파일 기반 영구 `ctx.storage` API를 도입하고, `ctx.settingsBridge`의 단축 별칭 계약(`.get()`, `.onChange()`, `.save()`)을 완성합니다.

## 핵심 변경사항
- 데스크톱에서는 호스트 소유 파일(`HOST_DATA_DIR/plugin-storage/<pluginId>.json`), 원격 웹에서는 격리된 확장·유저스크립트 저장소에 영구 저장되도록 `ctx.storage`를 업그레이드하여 랜덤 포트 재시작 시 설정이 초기화되지 않도록 했습니다.
- `AddonContextV3` 및 `@extenra/sdk` TypeScript 정의에 `ctx.storage.getAll()`, `ctx.storage.setMany()`, `ctx.storage.getPersistenceMode()`를 추가했습니다.
- `ctx.settingsBridge`에 `.save()`와 짝을 이루는 `.get()` 및 `.onChange()` 단축 별칭을 추가해 단축 브리지 API를 사용하는 v3 플러그인이 즉시 네이티브 설정 파일과 연동되도록 했습니다.

## 상세 변경 내역

### 보안 강화
- 데스크톱 호스트 파일 플러그인 저장소에 플러그인별 활성 IPC 바인딩, `PLUGIN_ID` 검증, 심볼릭 링크·정션 차단, 프로토타입 오염 방지 JSON 파싱 및 플러그인별 용량 제한을 강제했습니다.

### 신규 기능
- 모든 활성 `restricted`/`trusted` 플러그인을 대상으로 원자적 쓰기(`0o600`), TTL 정리 및 주입 전 스냅샷 하이드레이션을 제공하는 데스크톱 메인 프로세스 파일 저장소(`HOST_DATA_DIR/plugin-storage/<pluginId>.json`)를 추가했습니다.
- `ctx.storage.getAll()`, `ctx.storage.setMany(entries, opts?)`, `ctx.storage.getPersistenceMode()`(`'host-file' | 'gm-storage' | 'extension-storage' | 'local-storage' | 'memory'`)를 추가했습니다.
- 원격 웹 `ctx.storage`가 격리된 `GM_*` 또는 `chrome.storage.local` 저장소를 통해 하이드레이션·영구 저장되도록 지원했습니다.

### 버그 수정
- `ctx.settingsBridge.get()` 및 `ctx.settingsBridge.onChange()` 단축 별칭이 누락되어 `settingsBridge.get && settingsBridge.save`로 네이티브 브리지를 감지하는 신뢰 v3 플러그인이 출처 종속 `localStorage`로 폴백되던 문제를 수정했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **업그레이드 안내**: 데스크톱에서는 `addon-host --upgrade`(호스트 번들 재패치 불필요)를 실행하고, 원격 웹 번들은 `addon-host --build-remote`로 갱신하세요.
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.3.15...v3.4.0
