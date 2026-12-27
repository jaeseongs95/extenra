# 아키텍처 개요

[English](ARCHITECTURE.md) | **한국어** · [문서 목차](guide.ko.md)

Extenra는 벤더 중립 애드온 정책을 데스크톱 Electron/ASAR 패키징, 브라우저 배포 및 개별 호스트 프로필로부터 엄격히 분리하기 위해 헥사고날(포트·어댑터) 아키텍처를 따릅니다.

## 설계 배경

데스크톱 앱은 자동 업데이트 시 번들 리소스를 교체하는 경우가 많고, 사용자는 데스크톱 앱과 모바일·원격 웹 브라우저를 오가며 작업합니다. Extenra는 데스크톱의 콘텐츠 주소 기반 스테이징 런타임과 원격 웹의 격리된 유저스크립트/MV3 확장에서 동일한 모듈형 애드온 런타임(`AddonManifest.v4`)을 실행하도록 설계되었습니다.

## 구성요소 개요

```mermaid
flowchart LR
  CLI["호스트 CLI (src/cli)"] --> Core["핵심 정책 (src/core)"]
  CLI --> ElectronAdapter["Electron 어댑터 (src/adapters/electron)"]
  CLI --> RemoteAdapter["원격 웹 어댑터 (src/adapters/remote-web)"]
  Profiles["호스트 프로필 (src/profiles)"] --> CLI
  ElectronAdapter --> StagedRuntime["스테이징 런타임 (dist/runtime)"]
  StagedRuntime --> MainRuntime["메인 프로세스 서비스·브로커"]
  StagedRuntime --> Preload["샌드박스 프리로드 (World 998)"]
  Preload --> Kernel["렌더러 커널 & AddonContextV3"]
  RemoteAdapter --> RemoteBundle["유저스크립트 / 호스트 라이브러리 / MV3 확장"]
  RemoteBundle --> Kernel
  RemoteBundle -. "선택적 페어링 HTTPS 브리지" .-> MainRuntime
```

## 계층별 책임

### 1. 핵심 정책 (`src/core/`)
- **벤더·런타임 중립**: Electron, ASAR, 특정 앱 리터럴 및 직접적인 Node.js `fs`/`path` import가 전혀 없습니다(`FileSystemPort` 의존성 주입).
- **매니페스트 검증 및 정규화**: 순수 무의존성 JSON Schema Draft-07 검증기(`json-schema-validator.js`)로 `AddonManifest.v4` 모듈형 번들 스키마, SemVer 2.0.0 호환성, 명시적 `trustLevel`(`trusted` \| `restricted`) 및 realpath 경로 격리를 검증합니다.
- **정책 및 조율**: 기본 거부 SHA-256 신뢰 평가기(`trust-policy-port.js`), 슬롯·네임스페이스 충돌 감지기(`slot-registry.js`), 네트워크 송신 정책(`net-policy.js`), Tier-2 UI 스키마 검증기(`ui-schema-validator.js`), 서비스 ACL 정제기(`service-bus-policy.js`) 및 결정적 `loadOrder` 생명주기 계획기(`lifecycle-coordinator.js`)를 포함합니다.

### 2. 호스트 무관 CLI (`src/cli/`)
- `main.js`는 분리된 포트(`HostLifecyclePort`, `AddonStorePort`, `TrustPolicyPort`)를 `createCliApp(...)`로 조합합니다.
- Electron/ASAR 내부 구조나 구체적 호스트 프로필에 결합되지 않고 불투명 컨텍스트로 모든 CLI 명령을 위임합니다.

### 3. Electron 데스크톱 어댑터 (`src/adapters/electron/`)
- 트랜잭션 기반 런타임 스테이징(`runtime/<buildSha8>/`), 경량 로더 심 생성(`addon-host-loader.js`, `< 4096 B` 예산), 정확 크기 ASAR 부트스트랩 패치(`asar-patcher.js`), 백업 보관(`backups/`) 및 앱 자동 업데이트 생존(`update-reconciler.js`)을 구현합니다.
- 의도적 롤백 상태를 보존하며, 호스트 번들을 수정하기 전 원본 빌드 해시 무결성을 검증합니다.

### 4. 무의존성 스테이징 런타임 (`src/runtime/` -> `dist/runtime/`)
- **메인 프로세스 (`src/runtime/main/`)**: `session.defaultSession` 전용 프리로드 등록, 단일 사용 프레임·출처·논스 검증, `PortalArbiter`, `TrustVerifier`, `mainHook` 동결 브로커(`fs`, `electron`, `node_modules`, 절대 경로, `file://`, `.mjs`에 대한 `require()` 호출을 차단하는 경계·TOCTOU 보호 계층이며 OS 프로세스 샌드박스는 아님), `settingsBridge`, `configBridge`(`postWriteRpc` 갱신 및 선언적 `scopeActions` 포함), `netFetchBroker`(사전 DNS 조회 및 고정 IP/SNI 연결), `hostAdminService` 및 선택적 `remoteBridgeServer`를 제공합니다.
- **프리로드 (`src/runtime/preload/`)**: 단일 파일 샌드박스 프리로드(`preload-bridge.cjs`)가 Page World `0`에 전혀 노출하지 않고 Isolated World `998`에만 IPC를 연결합니다.
- **렌더러 커널 (`src/runtime/renderer/`)**: 단일 번들 커널(`kernel-bundle.cjs`)이 `AddonContextV3`, Shadow DOM 슬롯 격리, CSS 스코핑·정제, Tier 1/2/3 UI 매니저, 정제된 이벤트·서비스 버스 및 내장 closed Shadow DOM 애드온 관리 UI를 제공합니다.

### 5. 원격 웹 어댑터 (`src/adapters/remote-web/` & `scripts/build-remote.js`)
- 공유 렌더러 커널(`kernel.js`)과 `HostBridgePort` 계약을 공개 HTTPS `@require` 모듈형 유저스크립트, 단일 파일 유저스크립트 및 MV3 확장(`world: "ISOLATED"`)으로 패키징합니다.
- 엄격한 출처 허용 목록, 스코프 Trusted Types 강제, HTML 싱크 없는 DOM 도우미, 격리된 확장·유저스크립트 저장소, 슬롯 기반 closed Shadow DOM 다중 샌드박스 드로어 공존 및 선택적 데스크톱 Remote Host Bridge 페어링을 제공합니다.

### 6. 호스트 프로필 (`src/profiles/`)
- 특정 애플리케이션 경로, 허용 출처, UI 앵커, 선언적 설정 스코프는 모두 프로필 모듈(`antigravity.js`, `antigravity-remote-web.js`)에만 격리됩니다. 다른 데스크톱 앱도 `src/core/`나 `src/cli/` 수정 없이 자체 프로필과 포트를 연결해 사용할 수 있습니다.

## 설계 트레이드오프

- **`dist/runtime/` 무의존성 원칙**: 데스크톱 시작 속도를 빠르고 결정적으로 유지하며 호스트의 Node/Electron 의존성 충돌을 차단하는 대신, 자체 경량 검증기·번들러를 유지합니다.
- **콘텐츠 주소 스테이징(`runtime/<buildSha8>/`) + 경량 심**: 일반 Extenra 업그레이드 시 `app.asar`를 다시 패치하지 않고 새 런타임 파일 스테이징과 로더 심 갱신만으로 적용합니다.
- **명시적 `trusted` / `restricted` 분리**: 순수 UI 애드온(`restricted`)은 별도 승인 없이 안전하게 동작시키고, 파일시스템·루프백·문서 변환 기능(`trusted`)은 명시적 SHA-256 신뢰 승인을 거치도록 설계했습니다.

## 관련 문서

- [보안 모델 및 신뢰 경계](security-model.ko.md)
- [AddonManifest.v4 & `AddonContextV3` API 레퍼런스](API_V3.ko.md)
- [ADR-0002: 다중 파일 모듈형 렌더러 애드온](architecture/decisions/0002-multi-file-modular-renderer-addons.ko.md)
- [ADR-0003: 런타임 경계 및 거버넌스 예외 정책](architecture/decisions/0003-runtime-boundary-and-governance-exceptions.ko.md)
- [원격 웹 배포 가이드](REMOTE_WEB.ko.md)
