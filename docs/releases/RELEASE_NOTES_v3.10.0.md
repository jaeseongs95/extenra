# Extenra v3.10.0 (2026-12-06)

Minor feature release adding a declarative single-server refresh scope action (`refresh-server`) to `ctx.configBridge.invokeAction()` across Desktop IPC, compact thin shims, Remote Host Bridge, and `@extenra/sdk`.

## Highlights

- **Single-Server MCP Refresh Action (`refresh-server`)**: Added the `server-refresh` scope action kind and declared `'refresh-server'` (`access: 'rw'`) on `antigravity:mcp-config`, allowing authorized plugins to trigger a full per-server metadata refresh (`RefreshMcpServers` with `{ shallow: false, serverName }`) without direct Language Server access or manifest permission expansion.
- **Full Surface Parity (Desktop, Remote Web & `@extenra/sdk`)**: Exposed `'refresh-server'` in `ctx.configBridge.scopes[].actions` on Desktop, serialized it compactly in thin loader shims (`< 4 KB`), routed it seamlessly over Remote Host Bridge (`/v1/config/action`), and added built-in `refresh-server` and scope-metadata parity to `@extenra/sdk` `createTestHost`.

## Added

- **`server-refresh` Scope Action Executor**: Added `server-refresh` (compact shim code `r`) with strict `serverName` validation (non-empty, `<= 128` characters, no control characters or unsafe property names) and standardized `{ ok, scopeId, actionId, serverName, hostRefreshed, hostRefreshReason, reason }` DTO responses.
- **Antigravity Profile & SDK Parity**: Registered `'refresh-server'` on `antigravity:mcp-config`, forwarded host `actions` / `supportsRefresh` / `supportsBackups` metadata in `createTestHost`, and updated `packages/sdk/index.d.ts` and bilingual `API_V3` documentation.

## Security

- **Permission Intersection Preserved**: `'refresh-server'` requires `rw` access on both the host scope and plugin manifest declaration (`ERR_CONFIG_SCOPE_READ_ONLY` for read-only plugins), keeping existing least-privilege boundaries intact.
- **Security Policy**: Supported security updates apply to the `3.10.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.10.0/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.10.0/SECURITY.ko.md)).

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Restart the desktop host application after upgrading, then rebuild connected Remote Web bundles:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.8...v3.10.0

---

# Extenra v3.10.0 (한국어)

배포일: 2026-12-06

데스크톱 IPC, 경량 로더 심, Remote Host Bridge 및 `@extenra/sdk` 전반에서 `ctx.configBridge.invokeAction()`을 통해 단일 MCP 서버 메타데이터를 강제 갱신할 수 있는 선언형 스코프 액션(`refresh-server`)을 추가한 마이너 기능 릴리즈입니다.

## 핵심 변경사항

- **단일 MCP 서버 강제 갱신 액션 (`refresh-server`)**: `server-refresh` 스코프 액션 유형을 도입하고 `antigravity:mcp-config`에 `'refresh-server'`(`access: 'rw'`)를 선언했습니다. 권한이 있는 플러그인이 Language Server에 직접 통신하거나 매니페스트 권한을 확장하지 않고도 서버별 메타데이터 전체 갱신(`RefreshMcpServers` `{ shallow: false, serverName }`)을 안전하게 요청할 수 있습니다.
- **데스크톱·원격 웹·`@extenra/sdk` 전체 패리티**: 데스크톱 `ctx.configBridge.scopes[].actions` 노출, 경량 로더 심(`< 4 KB`) 압축 직렬화, Remote Host Bridge(`/v1/config/action`) 전달, 그리고 `@extenra/sdk` `createTestHost` 기본 `refresh-server` 핸들러 및 스코프 메타데이터 전달을 함께 지원합니다.

## 신규 기능

- **`server-refresh` 스코프 액션 실행기**: `server-refresh`(경량 심 코드 `r`) 실행기와 `serverName` 엄격 검증(빈 값·128자 초과·제어문자·안전하지 않은 키 차단) 및 표준 응답 DTO(`{ ok, scopeId, actionId, serverName, hostRefreshed, hostRefreshReason, reason }`)를 추가했습니다.
- **Antigravity 프로필 및 SDK 동기화**: `antigravity:mcp-config`에 `'refresh-server'`를 등록하고, `createTestHost`의 `actions`·`supportsRefresh`·`supportsBackups` 메타데이터 전달, `packages/sdk/index.d.ts` 타입 정의, 영·한 `API_V3` 문서를 동기화했습니다.

## 보안

- **최소 권한 교집합 유지**: `'refresh-server'`는 호스트 스코프와 플러그인 매니페스트 양쪽 모두 `rw` 권한이 있을 때만 실행되며 읽기 전용(`ro`) 플러그인에서는 `ERR_CONFIG_SCOPE_READ_ONLY`로 차단됩니다.
- **보안 정책**: `3.10.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.10.0/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.10.0/SECURITY.ko.md)).

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 업그레이드 후 데스크톱 호스트 앱을 1회 재시작하고 원격 웹(Remote Web) 번들을 다시 빌드하세요:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.8...v3.10.0
