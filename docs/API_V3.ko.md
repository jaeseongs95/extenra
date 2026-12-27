# AddonManifest.v4 & `AddonContextV3` API 레퍼런스

[English](API_V3.md) | **한국어** · [문서 목차](guide.ko.md)

Extenra는 단일 `schemaVersion: 4` 모듈형 번들 계약 위에서 엄격한 권한 게이팅을 갖춘 **API-First 3-Tier 점진적 추상화**(`AddonManifest.v4` + `AddonContextV3`)를 제공합니다.

## 0. `AddonManifest.v4` 모듈형 번들 계약

`v6.0.0`부터 모든 렌더러 애드온은 `entry.rendererBundle`로 다중 파일 CommonJS/JSON 번들 디렉터리를 선언합니다:

```json
{
  "schemaVersion": 4,
  "apiVersion": 3,
  "pluginId": "example-addon",
  "displayName": "Example Addon",
  "version": "1.0.0",
  "capabilities": ["renderer"],
  "entry": {
    "rendererBundle": {
      "rootDir": "src",
      "entryFile": "index.js",
      "format": "cjs"
    }
  },
  "integrity": {
    "rendererBundleSha256": "<64-hex-merkle-digest>"
  }
}
```

- 상대 경로 `require('./helper')` 및 `require('./data.json')` 호출은 `rootDir` 내부로만 격리 해석되며 JSON 모듈은 깊은 동결(deep-freeze) 상태로 제공됩니다.
- 구버전 `schemaVersion: 3`, `entry.rendererScript`, `integrity.rendererSha256`은 `v6.0.0`에서 실패 닫힘(fail-closed)으로 거부됩니다. 자세한 결정 배경은 [ADR-0002](architecture/decisions/0002-multi-file-modular-renderer-addons.ko.md)를 참고하세요.

## 1. 3-Tier 호스트 UI 구조

| 계층 | 소유 경계 | 주요 API | 권장 용도 |
| --- | --- | --- | --- |
| **Tier 1 (Zero-DOM 시맨틱 표면)** | 호스트 100% | `ui.showToast`, `ui.confirm` (`details`, `codeBlock`, `variant`), `ui.prompt`, `ui.registerCommand` (`getLabel`, `shortcut`, `update()`), `ui.registerStatusItem` 및 `ui.registerSectionAction` (`surfaces`, `getLabel`, `hasSectionTarget`), `ui.registerSettingsPage` (`inline-settings`), `ui.openHostBridgeDialog` | Desktop 및 Remote Web 공통 알림, 확인/입력 다이얼로그, 상태바 항목, 섹션 액션, 설정 페이지 |
| **Tier 2 (호스트 배치 오버레이 + 선언형 JSON 스키마)** | 호스트가 좌표·플립/시프트·모바일 바텀시트·Top Layer·`handle.surfaceMode`·`Addon: <displayName>` 배지 소유 | `ui.openPopup`, `ui.openModal`, `ui.openPanel` (`PlacementSpec` `anchorRect`, `tabs` 포함 18종 폐쇄형 프리미티브, `tooltip`/`error`/`inputMode`, `subtitle`/`badges`/`actions[]` 리치 `list` 항목, 정적 `visibleWhen` / `disabledWhen`, 동일 상태 시 건너뛰는 `handle.update(nextTree)`) | 직접 DOM 배치 코드를 작성하지 않는 팝업, 빠른 설정 패널, 폼, 드로어 |
| **Tier 3 (통제된 탈출구)** | 호스트가 Shadow DOM 격리 및 `--ag-*` 토큰 소유, 플러그인이 내부 DOM 소유 | `ui.mountCanvas` (멱등 라이브 토큰 CSS 동기화), `ui.createStyleElementSafe`, `dom.*` (`trusted` 전용 `document-transform`) | 커스텀 캔버스 UI 또는 호스트 문서 변환 |

## 2. `AddonContextV3` 네임스페이스

### 상시 제공 네임스페이스

| 네임스페이스 | 요약 |
| --- | --- |
| `apiVersion` | 상수 `3` |
| `meta` | 동결된 플러그인 메타데이터(`pluginId`, `displayName`, `version`, `trustLevel`) |
| `env` | 활성 `surface`(`desktop` \| `remote-web`), `hostVersion`, `layoutMode`, 기능 플래그(`hasRemoteHostBridge`, `hasConfigBackups`, `hasStructuredDiagnostics` 등; 원시 `hostProfileId` 비노출), `getRemoteBridgeState()`, `onRemoteBridgeChange()`, `openExternal(url)` (`https:` 전용·userinfo 차단) |
| `theme` | 호스트 테마 모드, `--ag-*` 디자인 토큰(`--ag-accent-subtle`, `--ag-success-subtle`, `--ag-warning-subtle`, `--ag-danger-subtle`, `--ag-hover-bg`, `--ag-surface-alt` 포함) 및 `onDidChange` |
| `i18n` | 호스트 로케일 상태, 정규화된 `getLanguage()`, `createTranslator(bundles)` 및 변경 구독 |
| `ui` | `permissions.ui`에 따라 허용된 Tier 1/2/3 UI 표면(`ui.openHostBridgeDialog()`, `ui.hasSectionTarget()` 포함) |
| `storage` | 호스트 영구 저장 플러그인 전용 KV 저장소(`get`, `getAll`, `has`, `getQuota`, `compareAndSet`, `set`, `setMany`, `delete`, `keys`, `clear`, `getPersistenceMode`, `onDidChange`) — 데스크톱에서는 `HOST_DATA_DIR/plugin-storage/<pluginId>.json`(랜덤 포트 재시작 면역), 원격 웹에서는 격리된 확장·유저스크립트 저장소에 저장 |
| `events` | 정제된 플러그인 간 pub/sub 버스(`host:*` 발행은 호스트 런타임 전용 예약) |
| `services` | 기본 거부 `allowedCallers`, `visibility: 'host-only'`, `onDidChange`, `whenReady` 및 페이로드 정제가 적용된 플러그인 간 RPC(`<pluginId>.<name>`) |
| `lifecycle` | `signal`(`AbortSignal`), `isVisible`, `onVisibilityChange`, `whenDomReady`, 자동 정리 타이머(`setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`), `createDisposableStore` 및 `onDispose(fn)` |
| `clipboard` | 권한 검증이 적용된 클립보드 쓰기 도우미(`writeText(text)`) |
| `files` | DOM 우회 없는 텍스트 파일 내보내기·가져오기 도우미(`exportText(opts)`, `importText(opts)`) |
| `security` | 상시 제공 Fail-Closed 오류 정규화기(`sanitizeError(err, opts?)` — 동결된 `SanitizedError`: `{ code, reason, category, httpStatus, retryable, safeSummary }`, `reason === code` 반환) 및 선형 시간 텍스트 마스킹 도우미(`redactText(text)`) |
| `updates` | 자기 자신 전용 업데이트 상태·검증 API(`getStatus()`, `check()`, `requestUpdate()`, `onStatusChange(cb)`); Desktop에서는 신뢰 소스 검증·스테이징을 수행하며 Remote Web에서는 `supported: false` (`ERR_UPDATE_DESKTOP_ONLY`) 반환 |

### `AddonManifest.v4` 선택적 업데이트 메타데이터
플러그인은 사용자가 별도로 소스를 연결하기 전에도 호스트가 신뢰 소스를 조회할 수 있도록 최상위 `update` 필드(`{ github: "owner/repo", assetName?: "bundle.tar.gz", checksumAsset?: "SHA256SUMS.txt", channel?: "stable" | "prerelease" }`)를 선택적으로 선언할 수 있습니다(`trusted-sources.json` 정책 적용).

### 권한 게이팅 네임스페이스

아래 네임스페이스는 매니페스트 선언, 신뢰 정책 승인, 활성 표면 지원 조건을 모두 충족하지 않으면 `undefined`입니다:

#### `ctx.net` (`canFetch`, `fetch`, `resolvePort`, `allocatePort`, `releasePort`, `listPorts`)
- **`canFetch(url)`**: 브로커 호출 없이 선언된 URL 허용 정책에 대해 `{ allowed, channel, reason, requiresUserApproval }`를 반환하는 동기 사전 검사 메서드입니다.
- **`fetch(url, init?)`**: `init.signal`(`AbortSignal`)을 통한 실시간 요청 취소를 지원하며(취소 시 `{ ok: false, reason: 'ERR_NET_ABORTED', aborted: true }` 반환), 비열거 `.text()` / `.json()` 응답 도우미를 제공합니다.
- **`resolvePort(target)`**: 선언된 명명 `localLoopback` 타깃에 대한 호스트 소유 루프백 임대 정보(`{ ok, pluginId, target, host, port, origin, leaseId, preferredPort, fallbackUsed, allocatedAt, hostPid, reason }`)를 데스크톱(또는 원격 웹에서 인증된 Remote Host Bridge 읽기 전용 경유)으로 조회합니다.
- **`allocatePort(target, options?)`**: 데스크톱 `trusted` 전용 포트 임대 할당 API입니다(`{ forceRotate?: boolean }`로 기존 임대를 새 가용 `127.0.0.1` 포트로 회전 가능). 원격 웹에서는 `ERR_PORT_MUTATION_DESKTOP_ONLY`를 반환합니다.
- **`releasePort(target)`**: 데스크톱 `trusted` 전용 포트 임대 해제 API입니다(`{ ok, pluginId, target, released, reason }`). 원격 웹에서는 `ERR_PORT_MUTATION_DESKTOP_ONLY`를 반환합니다.
- **`listPorts()`**: 호출 플러그인이 소유한 활성 루프백 포트 임대 목록(`{ ok, ports, reason }`)을 조회합니다.
- **`permissions.net.httpsHosts`** (Desktop 및 Remote Web):
  - 공개 HTTPS FQDN만 허용합니다(`253`자 이하; 원시 IP, `localhost`, 내부 접미사, 금지된 인증 출처 차단).
  - `credentials: 'omit'`, 수동 리다이렉트 검증(최대 3홉, 매 홉 허용 목록 재검증 및 교차 출처 민감 헤더 제거), Desktop 메인 프로세스 사전 DNS 조회(사설/루프백/링크로컬/IMDS 주소 차단 및 조회 IP + TLS SNI 고정 연결)를 강제합니다.
- **`permissions.net.localLoopback`** (Desktop `trusted` 전용 또는 인증된 Remote Host Bridge 경유 Remote Web):
  - 명시적 정수 포트(`1024..65535`) 또는 프로필 명명 타깃만 허용하며 `127.0.0.1`로 정규화하고 리다이렉트를 허용하지 않습니다.

#### `ctx.secrets`
`permissions.secrets`를 선언한 `trusted` 플러그인에 제공되며 `set`, `has`, `delete`, `keys`, `getPersistenceMode`, `onDidChange(cb)` 및 선택적 `get`(`allowRead: true` 선언 시)을 제공합니다.

#### `ctx.configBridge`
`permissions.configBridge.scopes`를 선언한 `trusted` 플러그인에 제공되며(Desktop IPC 또는 인증된 Remote Host Bridge), 스코프 선언 메타데이터(`displayPath`, `supportsRefresh`, `supportsBackups`, `actions`)와 형제 `plugin.json` 메타데이터(`item.meta`)를 함께 제공합니다:

| 메서드 | 권한 | 동작 |
| --- | :---: | --- |
| `read(scopeId)` | `ro` \| `rw` | 지정된 호스트 설정 스코프 및 CAS `sha256`·`displayPath` 메타데이터 조회 |
| `write(scopeId, data, opts?)` | `rw` | CAS 동시성 제어·백업 순환을 적용한 원자적 JSON 저장 및 선택적 `postWriteRpc` 호스트 갱신(`hostRefreshed`, `hostRefreshReason` 반환) |
| `refresh(scopeId)` | `ro` \| `rw` | `postWriteRpc`가 선언된 스코프의 수동·재시도 호스트 갱신 RPC 호출 |
| `invokeAction(scopeId, actionId, payload?)` | 액션별 `ro` \| `rw` | 프로필에 선언된 메인 프로세스 스코프 액션 실행(예: `antigravity:mcp-config`의 `get-states`, `start-oauth`, `complete-oauth`, `disconnect-oauth`, `refresh-server`) — 권한 교집합과 민감 정보 마스킹 투영 강제 |
| `listBackups(scopeId)` | `ro` \| `rw` | 선언된 설정 스코프의 순환 백업 목록 조회 |
| `restoreBackup(scopeId, opts?)` | `rw` | CAS `expectedSha256` 검증 및 선택적 호스트 갱신을 포함해 지정(또는 최신) 백업 복원 |

#### `ctx.settingsBridge`
`settingsBridge`를 선언한 `trusted` 플러그인에 제공되며, 깊은 동결 설정 스냅샷과 원자적 호스트 파일 저장(`get()` / `getSettings()` / `getSnapshot()`, `onChange(cb)` / `onSettingsChange(cb)` / `onDidChange(cb)`, `save(data)` / `saveSettings(data)`)을 제공합니다. `v5.0.0`부터 `settingsBridge.rejectSecrets`의 기본값은 `true`(기본 거부)이며, `rejectSecrets: false`로 명시적 해제하지 않는 한 Desktop IPC, Remote Host Bridge, 원격 웹 로컬 저장소 및 `@extenra/sdk` 테스트 호스트 전 경계에서 평문 시크릿 키·자격 증명 저장을 차단(`ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN`)합니다.

#### 구조화 호스트 진단 (`diagnostic`)
`ctx.net`, `ctx.secrets`, `ctx.configBridge`, `ctx.settingsBridge`, `ctx.clipboard`, `ctx.files`, `ctx.env.openExternal`, `ctx.ui.openHostBridgeDialog`, `ctx.updates`의 모든 실패 응답은 기존 `.reason` / `.hostRefreshReason` 필드를 유지하면서 깊은 동결 `diagnostic` 객체(`{ code, category, httpStatus, retryable, safeSummary }`, `category`: `'auth' | 'network' | 'timeout' | 'validation' | 'permission' | 'conflict' | 'filesystem' | 'unavailable' | 'rate_limit' | 'internal'`)를 함께 반환합니다(호스트 갱신 RPC 실패 시 `hostRefreshDiagnostic` 포함). `get-states` 스코프 액션의 서버 오류 투영은 표준 `servers[name].diagnostic`(및 `needsAuth`) 객체를 사용합니다. 지원 여부는 `ctx.env.capabilities.hasStructuredDiagnostics`로 확인할 수 있습니다.

#### `ctx.dom`
매니페스트로 게이팅되는 DOM 도우미(`getNoTranslateSelector`, `observeRegion`, `pauseWhile`/`takeRecords`/`ignoreHostOwned`를 지원하는 `observeMutations`, `queryAnchor`, `listAnchors`, `isElementInsideIgnored`, `mountSlot`, `unmountSlot`)입니다.

## 3. 개발자 SDK (`@extenra/sdk`)

런타임 호스트의 의존성 0개 원칙을 유지하기 위해 `packages/sdk/`에 별도 `devDependency` 패키지로 분리되어 있습니다:

- 전체 TypeScript 타입 정의(`packages/sdk/index.d.ts`, `browser.d.ts`, `test-host.d.ts`, `test-harness.d.ts`) 및 진입점(`@extenra/sdk`, `@extenra/sdk/browser`, `@extenra/sdk/test-host`, `@extenra/sdk/test-harness`, `@extenra/sdk/cli`)
- `defineAddon()` 및 `h()` 선언형 UI 트리 빌더
- 단독 설치 환경에서 동작하는 무의존성 `createTestHost({ surface: 'desktop' | 'remote-web', hostVersion?, remoteBridgeConnected?, uiAnchors?, onOpenHostBridgeDialog?, onClipboardWrite?, onOpenExternal?, onConfigScopeRefresh?, onConfigScopeAction? })` 패리티 테스트 하네스(`TestHarnessV1`, `testHarnessVersion: 1`: 읽기 전용 JSON DTO 스냅샷과 실제 이벤트 경로 기반 `dismissToast`, `triggerToastAction`, `respondDialog`, `triggerOverlayNode`, `closeOverlay`, `getOverlayCanvas`, `getSettingsUiState`, `getMountedArtifactSummary` 제공)
- Node 및 Chromium CDP 실브라우저 겸용 UMD 하네스 `packages/sdk/dist/test-harness-browser.js`(`module.exports` 및 `globalThis.ExtenraTestHarness.createKernelTestHarness(kernel, hostToken)`) — 동일한 읽기 전용 DTO 계약 및 `Input.dispatch*` 좌표용 `getTargetViewportBox(scope)` 제공
- 커널 번들 구분: `dist/runtime/renderer/kernel-bundle.cjs`는 Desktop Settings UI를 포함(`includeHostSettingsUi: true`)하며 `packages/sdk/dist/kernel-bundle.cjs`는 Remote Web 대상(`includeHostSettingsUi: false`)입니다
- 불투명 핸들 계약: Tier-2 선언형 스키마 오버레이는 `OverlayHandle.element === null`, `OverlayHandle.bodyEl === null`을 반환하며(`TestHarnessV1` DTO로 조회·제어), Tier-3 신뢰 캔버스 오버레이는 불투명 호스트 컨테이너를 노출합니다. 애드온 테스트에서 내부 `data-addon-host-*` 속성이나 Shadow DOM 모드에 의존하지 마세요
- 권장 파일 내보내기 경로: [정적 분석기 정책 v1](analyzer-policy.ko.md)의 허용 MIME 타입 목록과 함께 `ctx.files.exportText({ filename, content, mimeType })`를 사용하세요
- `--manifest <path>` 옵션, 선택적 `--from-esm <dir>` 트랜스파일러, `--policy <1>`, `--format <json|text>` 및 `addon-manifest.v4.json` / `addon-manifest.json` 자동 탐지를 지원하는 `extenra-addon` / `ag-addon` CLI(`init`, `check`, `dev`, `build`, `pack`) — 상세 명세는 [CLI 및 설정 레퍼런스](cli-reference.ko.md) 및 [정적 분석기 정책 v1](analyzer-policy.ko.md) 참고
- 재사용 가능한 GitHub Actions 워크플로 템플릿(`packages/sdk/templates/addon-release.yml`)
