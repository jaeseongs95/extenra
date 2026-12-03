# AddonManifest.v1 공통 플러그인 계약 명세

[English](SPEC_ADDON_MANIFEST_V1.md) · [문서 목차](guide.ko.md)

## 1. 목적

이 명세는 여러 네이티브 데스크톱 플러그인이 `app.asar`를 직접 덮어쓰거나 DOM 슬롯·네임스페이스·IPC 채널에서 충돌하거나 다른 플러그인 UI를 침범하지 않고 하나의 호스트 애플리케이션 안에서 공존하기 위해 반드시 따라야 하는 단일 공통 계약을 정의합니다.

## 2. 핵심 불변식

1. **어떤 플러그인도 `app.asar`를 직접 수정하지 않음**: `antigravity-native-addon-host`만이 `app.asar` 패치, 검증(빌드 해시 및 `patchedSha256`), 롤백을 수행합니다.
2. **스키마 및 호환성 검증**: 모든 매니페스트는 등록 시점과 런타임 로드 시점 모두에서 사전 컴파일된 검증기와 `ajv` 기반 `schemas/addon-manifest.v1.schema.json`, 그리고 `compatibility.hostProfile`·`compatibility.minHostVersion` 검증을 통과해야 합니다.
3. **명시적 신뢰 모델 (`trustLevel: "trusted" | "restricted"`)**:
   - `restricted` 애드온(및 `strictTrustPolicy: true` 환경에서 `trustLevel`을 생략한 애드온)은 `mainHook`(`ERR_RESTRICTED_MAIN_HOOK_FORBIDDEN`) 또는 `document-transform`(`ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN`)을 선언할 수 없으며, 스타일은 `[data-addon-host-owner="<pluginId>"]` 아래로 엄격히 자동 스코핑됩니다.
   - `trusted` 애드온은 `mainHook`(Electron 원본 `app`/`webContents`가 아닌 최소 권한 동결 브로커를 통해 실행) 또는 `document-transform`(필요 시 명시적으로 허용된 `{ scope: "global" }` 스타일 사용)을 선언할 수 있습니다.
   - `trustLevel` 생략은 비엄격 기본 모드에서 v1.0.x 매니페스트와 하위 호환을 유지하되 감사 추적을 위해 `implicitTrustLevel: true`로 표시됩니다.
4. **엄격한 엔트리 및 플러그인 디렉터리 격리**: `<pluginsRoot>/<pluginId>`와 `entry.rendererScript` / `entry.mainHookScript` 모두 주입된 `FileSystemPort` 기반 심볼릭 링크 해석 후에도 `<pluginsRoot>` 내부에만 위치해야 합니다.
5. **스코프 제한 기능 핸들 (`addonHost`) — 사칭 차단 및 소유자 CSS 격리**:
   - 호스트는 각 렌더러 플러그인을 자신의 `pluginId`, `trustLevel`, 선언된 `uiSlots[].slotId`에 묶인 불변 기능 핸들 `(function(addonHost) { ... })`로 감싸 실행합니다.
   - 플러그인은 다른 `pluginId`를 사칭하거나 선언되지 않은 슬롯을 마운트하거나 다른 플러그인을 언마운트·재스타일·해제할 수 없습니다.
   - `addonHost.mountSlot(slotId, parentEl?, { shadow?: boolean })`로 마운트되는 모든 UI 컨테이너에는 `translate="no"`, `data-addon-host-owner="<pluginId>"`, `data-addon-host-slot="<slotId>"` 및 호스트 프로필별 번역 제외 속성(예: `antigravity-desktop`의 `data-agy-no-translate="true"`)이 자동 부여됩니다. `{ shadow: true }` 전달 시 선택형 Shadow DOM 캡슐화가 적용됩니다.
   - `addonHost.injectStyle(styleId, cssText, { scope?: "owner" | "global" })`는 `@import`, `javascript:`, `expression(`, `behavior:`, `-moz-binding:`을 차단(`ERR_FORBIDDEN_CSS_CONSTRUCT`)하고, 비-`document-transform` 애드온의 CSS 선택자를 기본적으로 `[data-addon-host-owner="<pluginId>"]` 아래로 자동 스코핑하며, `{ scope: "global" }`은 `trusted` + `document-transform` 애드온에만 제한적으로 허용합니다(`ERR_FORBIDDEN_GLOBAL_STYLE_SCOPE`).
6. **`document-transform` 범위**: `slot: "document-transform"` 플러그인은 반드시 `scope: "native-host-only"`와 `isolation.respectsNoTranslate !== false`를 명시해야 하며, `addonHost.getNoTranslateSelector()`와 일치하는 모든 하위 트리를 건너뛰어야 합니다.
7. **네임스페이스 및 IPC 격리**: `isolation.storageNamespace`와 `isolation.ipcChannelPrefix`는 활성 플러그인 간 고유해야 하며, 겹치는 IPC 접두사는 거부됩니다(`ERR_IPC_PREFIX_CONFLICT`).
8. **비동기 장애 격리 및 읽기 전용 호스트 설정 게이트**: `config.json`은 애드온 호스트에 의해 절대 수정되지 않습니다. `plugins[pluginId].enabled === false`(또는 `config.json` 손상) 시 로드는 fail-closed로 중단되며 활성 `mainHook` 및 관리 리스너가 해제됩니다. 동기 예외와 반환된 Promise 거부·타임아웃은 모두 애드온 단위(`PENDING -> ACTIVATING -> ACTIVE / FAILED / DISPOSING -> DISPOSED`)로 격리·추적됩니다.

## 3. 기준 플러그인 프로필

| 플러그인 | 기능(`capabilities`) | UI 슬롯(`uiSlots`) | 격리 설정(`isolation`) |
| --- | --- | --- | --- |
| `ko-thought-translator` | `["renderer"]` | `[{ slot: "document-transform", slotId: "ko-translator.native-app", scope: "native-host-only" }]` | `noTranslate: false`, `i18nSelfManaged: true`, `respectsNoTranslate: true`, `storageNamespace: "ko-thought-translator"` |
| `antigravity-statusbar` | `["renderer"]` | `[{ slot: "status-bar", slotId: "antigravity-statusbar.root", exclusive: true }]` | `noTranslate: true`, `i18nSelfManaged: true`, `respectsNoTranslate: true`, `storageNamespace: "antigravity-statusbar"` |
| `antigravity-mcp-manager` | `["mainHook", "renderer"]` | `[{ slot: "settings-pane", slotId: "antigravity-mcp-manager.pane", exclusive: false }]` | `noTranslate: true`, `i18nSelfManaged: true`, `respectsNoTranslate: true`, `storageNamespace: "antigravity-mcp-manager"`, `ipcChannelPrefix: "mcp-manager:"` |

## 4. 런타임 API 표면

### 전역 읽기 전용 정보 (`window.__ADDON_HOST_API__`)
- `hostVersion`: string
- `hostProfileId`: string
- `getNoTranslateSelector()`: `"[data-addon-host-owner], [translate=\"no\"]"`와 프로필에 설정된 번역 제외 속성 선택자를 함께 반환합니다.

### 플러그인별 스코프 제한 기능 핸들 (`addonHost` 인자)
- `pluginId`, `trustLevel`, `loadOrder`, `hostVersion`, `hostProfileId`, `storageNamespace`, `ipcChannelPrefix`
- `getNoTranslateSelector()`: `window.__ADDON_HOST_API__.getNoTranslateSelector()`와 동일한 선택자를 반환합니다.
- `resolveAnchor(anchorKey)`: 의미적 `HostProfile.uiAnchors` 영역(`sidebar`, `overview-pane`, `status-bar`, `settings-pane`, `automation-page`, `customizations-page`, `modal-root`)을 현재 마운트된 실제 DOM 요소로 해석합니다(해당 뷰가 마운트되어 있지 않으면 `null` 반환).
- `mountSlot(slotId, parentEl?, { anchor?, position?, shadow?: boolean })`: 해당 플러그인 `uiSlots`에 선언된 `slotId`만을 소유자 격리 컨테이너(`data-addon-host-owner`, `data-addon-host-slot`, `data-addon-host-order`, `translate="no"`, 하위 `position: fixed` 유지를 위한 `contain: layout` 미사용)에 마운트하며, 공용 네이티브 영역 내부에서 `loadOrder` 순서대로 결정적으로 정렬합니다(`{ shadow: true }` 시 연결된 ShadowRoot 반환).
- `unmountSlot(slotId)`: 해당 플러그인이 소유한 슬롯만 제거합니다.
- `openModal(slotId, { title?, badge?, mode?: "dialog" | "popover", anchorEl?, placement?, ignoreOutsideClickEls?, width?, maxWidth?, closeOnBackdrop?, closeOnEsc?, shadow?, onClose? })` / `closeModal(slotId)` / `toggleModal(slotId, opts?)` / `isModalOpen(slotId)`: 최상위 `Escape` 닫기, 백드롭/바깥 클릭 처리, 포커스 복원, 다크/라이트 토큰, `role="dialog"`, 포털 컨테이너 `data-addon-host-owner="<pluginId>"`, 교차 플러그인 닫기 차단(`ERR_FORBIDDEN_CROSS_PLUGIN_MODAL`), `dispose()` 시 자동 정리를 지원하는 호스트 소유 단일 모달/팝오버 z-index 스택을 제공합니다.
- `registerAction({ surface, id, label, title?, description?, order?, source?, disabled?, onClick })` / `updateAction(id, patch)` / `unregisterAction(id)` / `listActions(surface)` / `onActionsChanged(surface, listener)`: `loadOrder`와 무관하게 표면 소유자(예: `status-bar`)와 기여 플러그인을 분리하는 호스트 중립 액션 기여 포트로, `onClick`에 `{ pluginId, actionId, surface, event, buttonEl, anchorEl, sessionId }`를 장애 격리와 함께 전달하고 `dispose()` 시 자동 정리합니다.
- `injectStyle(styleId, cssText, { scope?: "owner" | "global" })` / `removeStyle(styleId)`: CSS 이스케이프를 먼저 디코딩한 뒤 금지 구문(`@import`, `javascript:`, `expression(`, `behavior:`, `-moz-binding:`)을 검사하고, 엄격한 `@`-규칙 허용 목록(`@media`/`@supports`/`@container`/`@layer`/`@keyframes`만 허용; `@scope`, `@property`, `@starting-style`, `@font-face`, 이스케이프 `@`-규칙 차단)을 적용하며, 소유자 경계를 벗어나는 형제 선택자(`~`/`+`)를 거부하고, 규칙을 `[data-addon-host-owner="<pluginId>"]` 아래로 엄격히 스코핑합니다(`global` 스코프는 `trusted` + `document-transform` 전용).
- `listOwnedSlots()`: 해당 플러그인이 소유한 활성 `slotId` 목록을 반환합니다.
- `reportError(err)`: 호스트 인증 진단 버퍼(`collectRendererErrors()`)에 플러그인 런타임 오류를 기록합니다.
- `runSafe(fn)`: 처리되지 않은 거부가 발생하지 않는 프로토타입 안전 오류 포착 경계 내부에서 동기/비동기 콜백을 실행합니다.
- `addManagedListener(target, eventType, handler, opts?)`: `dispose()` 시 자동으로 해제되는 장애 격리 이벤트 리스너를 등록합니다.
- `onDispose(fn)` / `dispose()`: 해당 플러그인만의 기여 액션, 액션 구독, 열린 모달/팝오버, 관리 리스너, 콜백, 슬롯, 스타일을 정리합니다.

## 5. 메인 프로세스 훅 표면 (`entry.mainHookScript`)

`"mainHook"` 기능을 가진 플러그인(`trustLevel: "trusted"`)은 함수 또는 객체를 내보내며 **최소 권한 동결 브로커**(Electron 원본 `app` 또는 원본 `webContents`가 아님)를 전달받습니다.

- `activate({ app, hostBridge, pluginId, trustLevel, hostProfileId, hostVersion, isolatedWorldId, storageNamespace, ipcChannelPrefix })`: 동기+비동기 장애 및 타임아웃 경계(`mainHookTimeoutMs`) 안에서 1회 호출됩니다. `app`/`hostBridge`는 `getVersion()`, 허용 목록 기반 `getPath('userData' | 'temp' | 'logs')`, 자동 정리되는 `onBeforeQuit(fn)`만 노출합니다.
- `onWebContentsCreated({ app, hostBridge, contents, pluginId, isolatedWorldId, isAllowedRendererUrl })` (선택): 활성 상태에서 창 `webContents` 생성 시마다 호출됩니다. `contents`는 `getType()`, `getURL()`, `isDestroyed()`, 허용 목록 기반 `on()`/`removeListener()`, `executeInIsolatedWorld(code)`, 월드 ID 검증이 포함된 `executeJavaScriptInIsolatedWorld(worldId, sources, userGesture)`만 노출하며 URL 허용 목록 검증과 `dispose()` 또는 활성화 실패 시 자동 리스너 정리를 강제합니다.
- `dispose()` (선택, 동기 또는 비동기): 플러그인이 비활성화되거나 등록 해제될 때 자동으로 호출됩니다.
