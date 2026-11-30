# AddonManifest.v3 & `AddonContextV3` API 레퍼런스

[English](API_V3.md) · [문서 목차](guide.ko.md)

Extenra는 엄격한 권한 게이팅을 갖춘 **API-First 3-Tier 점진적 추상화**(`AddonManifest.v3` + `AddonContextV3`)를 제공하며, `v3.x` 전 기간 동안 `createV2CompatAdapter(v3)`를 통해 기존 `AddonManifest.v1` 및 `AddonManifest.v2` 플러그인의 하위 호환성을 유지합니다.

## 1. 3-Tier 호스트 UI 구조

| 계층 | 소유 경계 | 주요 API | 권장 용도 |
| --- | --- | --- | --- |
| **Tier 1 (Zero-DOM 시맨틱 표면)** | 호스트 100% | `ui.showToast`, `ui.confirm`, `ui.prompt`, `ui.registerCommand`, `ui.registerStatusItem`, `ui.registerSettingsPage` | Desktop 및 Remote Web 공통 알림, 확인/입력 다이얼로그, 상태바 항목, 설정 페이지 |
| **Tier 2 (호스트 배치 오버레이 + 선언형 JSON 스키마)** | 호스트가 좌표·플립/시프트·모바일 바텀시트·Top Layer·`Addon: <displayName>` 배지 소유 | `ui.openPopup`, `ui.openModal`, `ui.openPanel` (`PlacementSpec`, 16종 폐쇄형 프리미티브, 정적 `visibleWhen` / `disabledWhen`, `handle.update(nextTree)`) | 직접 DOM 배치 코드를 작성하지 않는 팝업, 빠른 설정 패널, 폼, 드로어 |
| **Tier 3 (통제된 탈출구)** | 호스트가 Shadow DOM 격리 및 `--ag-*` 토큰 소유, 플러그인이 내부 DOM 소유 | `ui.mountCanvas`, `ui.createStyleElementSafe`, `dom.*` (`trusted` 전용 `document-transform`) | 커스텀 캔버스 UI 또는 호스트 문서 변환 |

## 2. `AddonContextV3` 네임스페이스

### 상시 제공 네임스페이스

| 네임스페이스 | 요약 |
| --- | --- |
| `apiVersion` | 상수 `3` |
| `meta` | 동결된 플러그인 메타데이터(`pluginId`, `displayName`, `version`, `trustLevel`) |
| `env` | 활성 `surface`(`desktop` \| `remote-web`), `layoutMode` 및 기능 플래그(원시 `hostProfileId` 비노출) |
| `theme` | 호스트 테마 모드 및 `--ag-*` 디자인 토큰 |
| `i18n` | 호스트 언어 상태 및 변경 구독 |
| `ui` | `permissions.ui`에 따라 허용된 Tier 1/2/3 UI 표면 |
| `storage` | 호스트 영구 저장 플러그인 전용 KV 저장소(`get`, `getAll`, `set`, `setMany`, `delete`, `keys`, `clear`, `getPersistenceMode`, `onDidChange`) — 데스크톱에서는 `HOST_DATA_DIR/plugin-storage/<pluginId>.json`(랜덤 포트 재시작 면역), 원격 웹에서는 격리된 확장·유저스크립트 저장소에 저장 |
| `events` | 정제된 플러그인 간 pub/sub 버스(`host:*` 발행은 호스트 런타임 전용 예약) |
| `services` | 기본 거부 `allowedCallers`와 페이로드 정제가 적용된 플러그인 간 RPC(`<pluginId>.<name>`) |
| `lifecycle` | `AbortSignal` 및 `onDispose(fn)` 정리 콜백 등록 |

### 권한 게이팅 네임스페이스

아래 네임스페이스는 매니페스트 선언, 신뢰 정책 승인, 활성 표면 지원 조건을 모두 충족하지 않으면 `undefined`입니다:

#### `ctx.net.fetch(url, init?)`
- **`permissions.net.httpsHosts`** (Desktop 및 Remote Web):
  - 공개 HTTPS FQDN만 허용합니다(`253`자 이하; 원시 IP, `localhost`, 내부 접미사, 금지된 인증 출처 차단).
  - `credentials: 'omit'`, 수동 리다이렉트 검증(최대 3홉, 매 홉 허용 목록 재검증 및 교차 출처 민감 헤더 제거), Desktop 메인 프로세스 사전 DNS 조회(사설/루프백/링크로컬/IMDS 주소 차단 및 조회 IP + TLS SNI 고정 연결)를 강제합니다.
- **`permissions.net.localLoopback`** (Desktop `trusted` 전용 또는 인증된 Remote Host Bridge 경유 Remote Web):
  - 명시적 정수 포트(`1024..65535`) 또는 프로필 명명 타깃만 허용하며 `127.0.0.1`로 정규화하고 리다이렉트를 허용하지 않습니다.

#### `ctx.configBridge`
`permissions.configBridge.scopes`를 선언한 `trusted` 플러그인에 제공됩니다(Desktop IPC 또는 인증된 Remote Host Bridge):

| 메서드 | 권한 | 동작 |
| --- | :---: | --- |
| `read(scopeId)` | `ro` \| `rw` | 지정된 호스트 설정 스코프 및 CAS `sha256` 메타데이터 조회 |
| `write(scopeId, data, opts?)` | `rw` | CAS 동시성 제어·백업 순환을 적용한 원자적 JSON 저장 및 선택적 `postWriteRpc` 호스트 갱신(`hostRefreshed`, `hostRefreshReason` 반환) |
| `refresh(scopeId)` | `ro` \| `rw` | `postWriteRpc`가 선언된 스코프의 수동·재시도 호스트 갱신 RPC 호출 |
| `invokeAction(scopeId, actionId, payload?)` | 액션별 `ro` \| `rw` | 프로필에 선언된 메인 프로세스 스코프 액션 실행(예: `antigravity:mcp-config`의 `get-states`, `start-oauth`, `complete-oauth`, `disconnect-oauth`) — 권한 교집합과 민감 정보 마스킹 투영 강제 |

#### `ctx.settingsBridge`
`settingsBridge`를 선언한 `trusted` 플러그인에 제공되며, 깊은 동결 설정 스냅샷과 원자적 호스트 파일 저장(`get()` / `getSettings()` / `getSnapshot()`, `onChange(cb)` / `onSettingsChange(cb)` / `onDidChange(cb)`, `save(data)` / `saveSettings(data)`)을 제공합니다.

#### `ctx.dom`
매니페스트로 게이팅되는 DOM 도우미(`observeRegion`, `isElementInsideIgnored`, `mountSlot`, `unmountSlot`)입니다.

## 3. 개발자 SDK (`@extenra/sdk`)

런타임 호스트의 의존성 0개 원칙을 유지하기 위해 `packages/sdk/`에 별도 `devDependency` 패키지로 분리되어 있습니다:

- 전체 TypeScript 타입 정의(`packages/sdk/index.d.ts`)
- `defineAddon()` 및 `h()` 선언형 UI 트리 빌더
- `createTestHost({ surface: 'desktop' | 'remote-web', remoteBridgeConnected?, onConfigScopeRefresh?, onConfigScopeAction? })` 패리티 테스트 하네스
- `extenra-addon` / `ag-addon` CLI(`init`, `check`, `dev`, `build`, `pack`) — 상세 명세는 [CLI 및 설정 레퍼런스](cli-reference.ko.md) 참고
- 재사용 가능한 GitHub Actions 워크플로 템플릿(`packages/sdk/templates/addon-release.yml`)
