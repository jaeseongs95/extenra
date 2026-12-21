# 원격 웹 호스트 (`antigravity-remote-web`)

[English](REMOTE_WEB.md) | **한국어** · [문서 목차](guide.ko.md)

**Extenra** (`@extenra/host`, CLI `extenra`)는 공용 렌더러 커널(`src/runtime/renderer/kernel.js`)과 `HostBridgePort` 계약 위에 통합된 **범용 원격 웹 호스트**(`antigravity-remote-web`)를 제공합니다.

핵심 목표는 **외부 네트워크(LTE/5G, 타 기기, 사설 IP 불필요)를 포함한 모든 브라우저 환경에서 공개 HTTPS 1클릭 Userscript 설치 및 다중 애드온 공존**입니다. `antigravity-desktop`용으로 개발된 `AddonManifest.v4` 준수 모듈형 렌더러 플러그인은 `addon-host --build-addon-userscript` 한 번으로 공개 HTTPS `@require` Userscript로 배포할 수 있습니다.

## 배포 방식 비교 (공개 HTTPS 1차)

| 방식 | 동작 네트워크 | 설치 흐름 | 용도 |
| --- | --- | --- | --- |
| **1차: 공개 HTTPS 개별 애드온 `.user.js` (`@require`)** | **어디서나** (LTE/5G, 회사/외부 PC, 모바일, PC 꺼짐 OK) | 각 애드온 GitHub Release의 `.user.js` HTTPS 링크 1클릭 → 설치 및 자동 업데이트 | **표준 범용 배포** (다중 애드온 별도 샌드박스 자동 공존) |
| **2차: 로컬 단일 번들 `.user.js` 파일 이동** | 설치 후 **어디서나** (PC 불필요) | `addon-host --build-remote`로 만든 `antigravity-remote.user.js` 파일 1개를 클라우드·메신저로 옮겨 Import | 비공개·로컬 개발 애드온 사용 시 |
| **보조: 같은 Wi-Fi LAN QR (`--serve-remote`)** | **같은 Wi-Fi + 방화벽 개방 시에만** (사설 IP) | 같은 공유기 내 기기로 `.user.js`를 1회 복사하는 로컬 보조 도구 | 로컬 파일 수동 전송이 번거로울 때 |
| **보조: 데스크톱 MV3 확장 (`remote-dist/extension/`)** | 로컬 PC Chromium 전용 | `chrome://extensions` 압축해제 로드 (`world: "ISOLATED"`) | Userscript 관리자 미설치 데스크톱 Chrome/Edge |

## 플랫폼 지원 매트릭스

| 환경 | 권장 Userscript 관리자 | 비고 및 실제 제약 |
| --- | --- | --- |
| **iOS / iPadOS Safari** | **Userscripts** (무료 오픈소스 App Store 확장) | Safari 확장으로 동작. *홈 화면에 추가한 독립 실행 PWA 웹앱에서는 Safari 확장이 실행되지 않습니다.* |
| **Android Firefox / Edge** | **Violentmonkey** (Firefox) / **Tampermonkey** (Edge) | 공식 모바일 확장 스토어에서 설치 가능. *순정 Android Chrome은 확장·Userscript를 지원하지 않습니다.* |
| **macOS / Windows / Linux 브라우저** (Chrome, Edge, Firefox, Safari, Brave, Arc) | **Violentmonkey / Tampermonkey / Userscripts** | `@inject-into content` 격리 실행, `GM_getValue`/`GM_setValue` 영속 저장, `@updateURL`/`@downloadURL` HTTPS 자동 갱신 및 다중 애드온 단일 드로어 공존 지원 |

> **참고 (검증 경계)**: 로그인 후 동적 DOM 셀렉터와 브라우저 내 외부 번역 API CORS 정책은 실제 로그인 세션에 따라 달라질 수 있습니다.

## 통합 원격 호스트 브리지 (`v3.1.0+`)

개별 플러그인의 URL/토큰 입력 UI 없이 원격 웹에서 데스크톱 Native Host의 `ctx.settingsBridge` · `ctx.configBridge` · 신뢰 `localLoopback` `ctx.net.fetch`를 실시간 라우팅하려면:
1. 데스크톱 **설정 → 애드온 관리**에서 **원격 호스트 브리지**를 켭니다(기본 비활성, `127.0.0.1:19384`, 예약 파일 `remote-bridge.json` 256비트 토큰, 정확 일치 `Origin` CORS + Chrome PNA 프리플라이트 지원).
2. 외부·모바일 기기에서 접속할 때는 원하는 셀프 호스팅 방식으로 HTTPS 앞단을 붙여 **공개 HTTPS URL**에 입력합니다:
   - **공유기**: 포트포워딩(`443`) + DDNS + HTTPS 리버스 프록시(Caddy `reverse_proxy 127.0.0.1:19384`, Nginx Proxy Manager, 시놀로지 NAS 등). 평문 HTTP 외부 노출 금지.
   - **Cloudflare Tunnel**: `cloudflared tunnel --url http://127.0.0.1:19384`
   - **Tailscale Funnel**: `tailscale funnel 19384`
3. 1줄 페어링 코드(`ag-bridge-v1:...`)를 복사해 원격 웹 드로어 **Host Bridge** 탭(인덱스 3)에 한 번만 붙여 넣습니다.
4. **모바일 유저스크립트 자동 업데이트**: 같은 원격 호스트 브리지 카드에서 **모바일 자동 업데이트 URL 복사**를 눌러 모바일 브라우저(Android Firefox의 Violentmonkey 등) 주소창에 한 번만 열어 설치하세요. 브리지가 API 토큰과 분리된 읽기 전용 번들 토큰 경로로 `.meta.js`와 `.user.js`를 제공하며, 빌드 파일 타임스탬프 기반 `@version`과 `@updateURL` · `@downloadURL`을 자동 주입하므로 이후 PC에서 번들을 재빌드할 때마다 파일을 다시 옮기지 않아도 자동 업데이트됩니다.

## 아키텍처 및 SOLID 경계

- **호스트 프로파일 (`src/profiles/antigravity-remote-web.js`)**:
  - `id`: `'antigravity-remote-web'`
  - `compatibleHostProfiles`: `['antigravity-desktop']`
  - `supportedCapabilities`: `['renderer']`
  - `allowedOrigins`: `['https://antigravity.google.com']`
  - `trustedTypesPolicyName`: `'antigravity-remote-addon-host'`
  - `excludeOfflineConfigBridge`: `true`
  - Antigravity 전용 오리진, 네임스페이스, UI 앵커 셀렉터, 기본 배포 URL은 이 프로파일에만 격리됩니다.
- **벤더 중립 브라우저·전달 어댑터 (`src/adapters/remote-web/`)**:
  - `origin-guard.js`: Fail-closed 오리진 허용 목록 검증 (비-HTTPS 스킴, URL 자격 증명, 유사 도메인, `about:`, `data:`, `javascript:`, `file:` 차단).
  - `trusted-types-guard.js`: `default`·`dompurify`·`angular` 정책 생성 금지 및 HTML 문자열 싱크 무조건 거부.
  - `dom-guard.js`: HTML 싱크 제로 DOM 생성 도우미 (`createElement`, `textContent`, Shadow DOM 컨테이너 팩토리).
  - `remote-host-bridge.js`: 격리 저장소를 자동 선택하는 `HostBridgePort` 구현체. 유저스크립트에서는 `GM_getValue`/`GM_setValue`/`GM_deleteValue`(동기) 또는 `GM.*`(비동기 + `hydrateSettings()`), MV3 확장에서는 `chrome.storage.local`을 사용하며, 지원 저장소가 없을 때는 휘발성 메모리(`memory-ephemeral`)로 동작합니다(브리지 Bearer 토큰과 허용 목록은 페이지에서 접근 가능한 `window.localStorage`로 절대 폴백하지 않습니다).
  - `addon-collector.js`: `planAddonExecution`, `readVerifiedRendererBundle`, Default-Deny `trust-policy.json` `rendererBundleSha256` 검증을 재사용하며, `configBridge`에 의존하는 데스크톱 전용 애드온은 기본 제외(`ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE`)합니다.
  - `remote-bootstrap.js`: 오리진 검증 통과 시 공용 커널을 부팅하고, 정적 패킹 애드온 + `@require` 기반 동적 `registerAddon(descriptor)` 등록 애드온을 실행합니다. 모바일 우선 closed Shadow DOM 드로어(`44px` 터치 타깃, `<= 640px` 바텀 시트, `env(safe-area-inset-*)`, 슬롯 기반 다중 샌드박스 공존, 클릭 가능한 Settings Tab·Quick Actions)를 마운트합니다.
  - `qr-ascii.js` & `remote-lan-server.js`: 외부 의존성 0건의 ISO/IEC 18004 QR 코드 인코더 및 128비트 일회성 토큰 LAN HTTP 전송 서버 (`--serve-remote`).

## 플러그인 호환성 규칙

1. **매니페스트 수정 없는 자동 포함**: `compatibility.hostProfile: "antigravity-desktop"`을 선언하거나 생략한 `AddonManifest.v4` 렌더러 애드온은 원격 웹 패킹 시 기본으로 자동 포함됩니다.
2. **데스크톱 로컬 `configBridge` 애드온 기본 제외 (`v2.7.0`)**:
   - `configBridge.scopes`를 선언한 애드온(예: 로컬 `~/.gemini/config/mcp_config.json` 편집기)은 원격 웹에서 로컬 파일시스템에 접근할 수 없으므로 기본 제외(`ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE`)됩니다.
   - `compatibility.hostProfiles`에 `"antigravity-remote-web"`을 명시하거나 CLI에 `--include-offline-config-bridge`를 지정하면 포함할 수 있습니다.
3. **명시적 제외(Opt-out)**: `compatibility.excludeHostProfiles: ["antigravity-remote-web"]`, `"antigravity-remote-web"`을 제외한 명시적 `compatibility.hostProfiles`, 또는 `remote-preferences.json`에서 비활성화된 애드온은 제외됩니다.
4. **`mainHook` Fail-Closed 처리**:
   - 복합 역량 애드온(`["renderer", "mainHook"]`)은 `mainHook`을 안전하게 스킵하고 검증된 `rendererBundle`만 로드합니다.
   - `mainHook` 전용 애드온은 fail-closed(`ERR_UNSUPPORTED_HOST_CAPABILITY`)로 차단됩니다.
5. **SHA-256 신뢰 피닝**: `trustLevel: "trusted"` 또는 특권 기능(`settingsBridge`·`configBridge`·`document-transform`)을 선언한 애드온은 `trust-policy.json`의 SHA-256 승인이 일치해야 포함됩니다.

## 모듈형 공개 HTTPS `@require` 애드온 배포 및 다중 샌드박스 공존 (`v2.8.0`)

`antigravity-remote-host.lib.js`는 애드온 0건의 자립형 공개 HTTPS 호스트 라이브러리이며, **서로 다른 Userscript 샌드박스(Tampermonkey/Violentmonkey/Safari Userscripts)에 설치된 여러 애드온이 하나의 closed Shadow DOM 드로어(`#remote-addon-host-drawer-root`)와 슬롯 도크를 공유하며 자동 공존**합니다(각 샌드박스의 `hostToken`과 `GM_*` 저장소는 서로 격리 유지).

플러그인 저장소는 아래 CLI 명령 한 번으로 Acorn AST 보안 검증을 통과한 공개 HTTPS 배포용 `<pluginId>.user.js` + `<pluginId>.meta.js`를 결정적으로 생성해 GitHub Releases에 첨부할 수 있습니다:

```bash
node ./bin/addon-host.js --build-addon-userscript \
  --manifest path/to/addon-manifest.json \
  --plugin-dir path/to/plugin-root \
  --out-dir dist/userscript \
  --update-base-url https://github.com/<owner>/<repo>/releases/latest/download/
```

추가 옵션:
- `--host-lib-url <https-url>`: `@require` 호스트 라이브러리 URL (기본값: `https://github.com/jaeseongs95/extenra/releases/latest/download/antigravity-remote-host.lib.js`, HTTPS 전용)
- `--connect <hostname>` (반복 가능) + `--grant-xhr`: `GM_xmlhttpRequest`가 필요한 애드온에 허용 호스트 선언 (와일드카드 `*` 금지)
- `--check`: 임시 디렉터리 2회 빌드로 결정적 SHA-256 및 AST 위반 0건 검증

```js
// ==UserScript==
// @name         My Remote Addon
// @match        https://antigravity.google.com/*
// @run-at       document-idle
// @inject-into  content
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @require      https://github.com/jaeseongs95/extenra/releases/latest/download/antigravity-remote-host.lib.js
// ==/UserScript==

(function () {
  'use strict';
  const rt = globalThis.__addonHostRemoteRuntime;
  if (!rt) return;
  rt.registerAddon({
    pluginMeta: {
      schemaVersion: 4,
      pluginId: 'my-remote-addon',
      displayName: 'My Remote Addon',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      permissions: { ui: { settingsPages: true } },
    },
    entryKey: 'index.js',
    registerModules: function (defineJs, defineJson) {
      'use strict';
      defineJs(
        'index.js',
        function (module, exports, require, GM, GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_deleteValue, GM_listValues, GM_addStyle, GM_info, GM_openInTab, GM_registerMenuCommand, GM_notification, GM_download, GM_cookie, unsafeWindow, __addonHostRemoteRuntime) {
          'use strict';
          module.exports = function activate(ctx) {
            ctx.ui.registerSettingsPage({
              id: 'settings',
              title: 'My Addon Settings',
              schema: { type: 'stack', children: [{ type: 'text', text: 'AddonContextV3 기반 설정 화면입니다.' }] },
            });
          };
        }
      );
    },
  });
  rt.bootRemoteWebHost();
})();
```

## 빌드 · 모바일 QR 전달 · 검증

### 1. 결정적 호스트 전용 검증 (CI 안전, 개인 데이터 미포함)

```bash
node scripts/build-remote.js --no-addons --check
```

### 2. 로컬 사용자 번들 빌드

```bash
node ./bin/addon-host.js --build-remote
```

주요 옵션:

- `--out-dir <경로>`: 출력 디렉터리 (기본값: `dist/remote`, CLI 기본값은 프로필의 `~/.gemini/antigravity/remote-dist`)
- `--update-base-url <https-url>`: `antigravity-remote.user.js`와 `.meta.js`에 `@updateURL` / `@downloadURL` 삽입 (HTTPS 전용)
- `--include-offline-config-bridge`: 로컬 `configBridge` 전용 애드온도 강제 포함
- `--include-settings-snapshots`: 승인된 trusted `settingsBridge` 플러그인의 초기 스냅샷 포함 (개인 설정 유출 방지를 위해 기본 비활성)
- `--no-addons`: 애드온 0건의 호스트 전용 번들 생성

### 3. 같은 Wi-Fi 모바일 기기로 QR 일회성 전송 (`--serve-remote`)

```bash
node ./bin/addon-host.js --serve-remote --once
```

- 외부 의존성 없이 터미널에 UTF-8 QR 코드와 일회성 LAN URL(`http://<LAN-IP>:<port>/<128bit-token>/`)을 출력합니다.
- 허용된 정확한 경로(`/<token>/`, `/<token>/install`, `.user.js`, `.meta.js`, `.lib.js`) 외 모든 요청은 `404`로 차단하며 `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` 헤더를 강제합니다.
- 기본 `300초` TTL 후 자동 종료되며, `--once` 지정 시 첫 `.user.js` 다운로드 완료 직후 서버를 자동 종료합니다.

### 빌드 산출물

- `antigravity-remote.user.js`: **1차 범용 산출물** — iOS Safari(`Userscripts`), Android Firefox(`Violentmonkey`), 데스크톱(`Tampermonkey`/`Violentmonkey`)용 Userscript (`@inject-into content`, `@grant GM_getValue`/`GM_setValue`/`GM_deleteValue`, `@run-at document-idle`).
- `antigravity-remote.meta.js`: Userscript 매니저 자동 업데이트 메타데이터 헤더 파일.
- `antigravity-remote-host.lib.js`: `@require` 조합용 0-애드온 순수 호스트 런타임 라이브러리 (자동 부팅 없음).
- `extension/manifest.json` + `extension/content-script.js`: **2차 데스크톱 보조 산출물** — Chrome/Edge 압축해제형 MV3 확장 (`world: "ISOLATED"`).
- `remote-runtime.cjs`: 테스트 및 임베딩용 자립형 브라우저/Node 런타임 번들.
- `build-manifest.json`: 결정적 SHA-256 파일 목록, `userscript`·`extension` 메타데이터, 패킹된 애드온 및 제외 사유(`rejected`) 요약.

## 원격 웹 테스트 실행

```bash
node --test test/unit/v23-remote-web-adapter.test.js
node --test test/unit/v27-universal-remote-web.test.js
node --test test/unit/v603-self-update-compat-and-bundled-builder.test.js
node --test test/unit/v605-renderer-and-remote-regressions.test.js
node --test test/e2e/v23-remote-web-chromium.test.js
node --test test/e2e/v605-security-and-a11y.test.js
```
