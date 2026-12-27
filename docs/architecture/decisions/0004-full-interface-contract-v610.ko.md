# ADR-0004: 완전 인터페이스 계약 아키텍처

[English](0004-full-interface-contract-v610.md) | **한국어** · [문서 목차](../../guide.ko.md)

- **상태**: 승인됨
- **일자**: 2026-12-26
- **적용 범위**: 런타임 API(`AddonContextV3`), 공개 테스트 하네스 계약(`TestHarnessV1`), 버전화된 정적 분석기 계약(`AnalyzerPolicyV1`), SDK 테스트 호스트 로딩, Tier-2 오버레이 캡슐화 및 릴리즈 거버넌스
- **대체 범위**: [ADR-0003](0003-runtime-boundary-and-governance-exceptions.ko.md) 1절의 SDK 테스트 호스트 임시 `.cjs` 로딩 조항

## 배경

이전 버전에서는 애드온 프로덕션 코드가 `AddonContextV3` 뒤에 분리되어 있었으나, 소비자 관점의 두 경계에 여전히 호스트 내부 구현이 노출되어 있었습니다:

1. 공개 읽기 전용 테스트 조회·조작 계약이 없어 애드온 테스트가 내부 DOM 마커와 open Shadow DOM 탐색에 의존했습니다.
2. 정적 분석기 진단 및 한계 규칙에 버전화된 공개 계약이 없어, 내부 폴딩 개선이 구조화된 규칙 식별자나 등급 구분 없이 호환 애드온에 예기치 않은 영향을 줄 수 있었습니다.
3. 단독 SDK 테스트 호스트가 메모리 번들 적재를 위해 임시 `.cjs` 파일을 생성해 동적 모듈 로딩 최소화 원칙과 충돌했습니다.

## 검토한 대안

1. **내부 DOM 훅과 비버전 분석기 메시지를 유지** — 계약 설계 비용은 없지만 호스트 캡슐화가 강화될 때마다 애드온 테스트가 깨지며 확정 싱크 위반과 분석 한계가 혼동됩니다.
2. **3계층 인터페이스 계약, 정적 테스트 로딩 및 닫힌 Tier-2 오버레이 캡슐화 확립** — 런타임·테스트 하네스·정적 분석 계약을 명시적 버전으로 고정하고, `packages/sdk/src/test-host.js`에서 임시 `.cjs` 생성을 제거하며, Tier-2 스키마 오버레이에 closed Shadow DOM 격리와 마스킹된 불변 DTO 조회를 강제합니다.

## 결정 결과

선택한 대안: **대안 2**. 아래 네 가지 아키텍처 불변식을 적용합니다:

### 1. 3계층 공개 인터페이스 계약

- **런타임 계층 (`AddonContextV3`)**: 애드온은 역량으로 게이팅되는 네임스페이스(`ctx.ui`, `ctx.dom`, `ctx.storage`, `ctx.settings`, `ctx.configBridge`, `ctx.net`, `ctx.secrets`, `ctx.files`, `ctx.events`, `ctx.lifecycle`)만 사용합니다. 내부 `data-addon-host-*` 마커는 공개 계약이 아닙니다.
- **테스트 하네스 계층 (`TestHarnessV1`)**: `@extenra/sdk/test-host` 및 CJS/브라우저 겸용 UMD 하네스(`packages/sdk/dist/test-harness-browser.js`)는 `testHarnessVersion: 1`과 깊이 동결된 JSON 직렬화 가능 DTO 스냅샷(`getToasts`, `getDialogs`, `getOverlays`, `getOverlayState`, `getOverlayNode`, `getStatusItems`, `getSectionActions`, `getSettingsPages`, `getSettingsUiState`, `getCommands`, `getErrors`, `getMountedArtifactSummary`) 및 신뢰 이벤트 경로 도우미(`dismissToast`, `triggerToastAction`, `respondDialog`, `triggerOverlayNode`, `closeOverlay`)를 제공합니다. 비밀번호 입력 필드와 프롬프트는 대소문자·공백 여부와 무관하게 민감 값을 `null`로 마스킹합니다.
- **정적 분석 계층 (`AnalyzerPolicyV1`)**: `packages/sdk/src/analyzer-policy.js`를 `ag-addon check`와 `scripts/build-remote.js`의 단일 진실 공급원으로 두고, `policyVersion: 1` / `policyRevision: '1.0'` 결과와 `CONFIRMED_SINK`·`DYNAMIC_TARGET`·`ANALYZER_LIMIT` 등급의 구조화 `diagnostics[]` 및 허용 내보내기 MIME 목록을 반환합니다. 지원하지 않는 `--policy` 값은 기본 거부로 실패합니다.

### 2. `packages/sdk/src/test-host.js`의 정적 팩토리 맵 및 디스크 직접 적재

- `createTestHost()`는 더 이상 인메모리 번들 적재에 임시 `.cjs` 파일을 생성하거나 `require(tmpFile)`을 호출하지 않습니다.
- 인메모리 번들은 정적 `(module, exports, require)` 팩토리 맵으로 실행하며, `mountPluginDir()`는 검증된 디스크 모듈을 직접 적재하고 `dispose()` 시 마운트된 상태를 완전히 정리합니다.

### 3. Tier-2 스키마 오버레이 및 인라인 설정의 closed Shadow DOM 캡슐화

- 스키마 기반 Tier-2 오버레이와 비캔버스 인라인 설정 페이지는 `closed` Shadow DOM 루트를 연결하고, 애드온 핸들에서 `element: null`·`bodyEl: null` 및 `getElementById() === null`을 반환하며, 동결된 읽기 전용 `attributionBadge` 파사드만 노출합니다.
- 자동 검증은 내부 섀도 루트를 관통하지 않고 `TestHarnessV1` DTO와 Chromium 신뢰 입력 이벤트로 상태·포커스·배치를 확인합니다.

### 4. 품질 게이트 및 전진 전용 릴리즈 범위

- 기능 검증은 결정적 빌드, 무의존성 AST 검사, 크로스 OS CI, Linux 비루트 실행, 공개 보안 위생 및 SonarQube 품질 게이트(Quality Gate `OK`, 미해결 이슈·핫스팟·경고 0건, 중복률 `< 1.0%`, 전체·신규 코드 커버리지 `>= 85.0%`)를 기준으로 합니다.
- `main` 병합, 패키지 버전 상향, 태그 생성, npm 발행 및 라이브 릴리즈 수정은 독립 검수 후 명시적 릴리즈 승인 시점까지 보류합니다.

## 결과

- **장점**:
  - 애드온과 테스트 스위트가 호스트 내부 DOM 마커 및 Shadow DOM 모드로부터 완전히 분리됩니다.
  - 분석기 진단이 기계 판독 가능하고 버전화되어 확정 위반과 정적 분석 한계가 명확히 구분됩니다.
  - 임시 `.cjs` 생성 제거로 SDK 테스트 호스트 내부의 동적 파일 기반 적재가 사라집니다.
  - 공개 테스트 DTO에서 프롬프트·오버레이 비밀번호 값이 항상 마스킹됩니다.
- **트레이드오프**:
  - 이전 호스트 내부 셀렉터를 직접 조회하던 애드온 테스트는 `TestHarnessV1` API로 이전해야 합니다.
  - 데스크톱 커널 번들(`dist/runtime/renderer/kernel-bundle.cjs`)과 브라우저 하네스 번들(`packages/sdk/dist/test-harness-browser.js`)의 `testHarnessVersion` 정합성을 함께 유지해야 합니다.
