# Extenra v6.1.0 Release Notes

**English** | [한국어](#한국어) · [Release Archive](https://github.com/jaeseongs95/extenra/blob/v6.1.0/docs/releases/README.md)

- **Version**: `6.1.0`
- **Release Date**: `2026-12-27`
- **Runtime `buildSha8`**: `c2dc5d0c` (`78` files)
- **Host Library (`antigravity-remote-host.lib.js`) SHA-256**: `c95a52216561dc1b452d827bf99f27a30fbd30a54fcc4a8696e40d914f1182c1`
- **Type**: Minor release (Full Interface Contracts `TestHarnessV1` & `AnalyzerPolicyV1`, defense-in-depth security & isolation hardening, live Chromium UI/UX & accessibility polish)

## Summary

Extenra `v6.1.0` closes the remaining contract boundaries between the host framework and addon consumers by introducing versioned, public **Test Harness (`TestHarnessV1`)** and **Static Analyzer Policy (`AnalyzerPolicyV1`)** interfaces alongside comprehensive runtime, filesystem, Remote Web, and renderer isolation hardening.

## Highlights

- **Public `TestHarnessV1` Testing Contract**: Addon tests can now inspect and interact with closed Shadow DOM toasts, confirmation/prompt dialogs, declarative overlays, registered commands, and status items through frozen, secret-masked public harness APIs (`getToasts()`, `getDialogs()`, `respondDialog()`, `getOverlays()`, `triggerOverlayNode()`, `getCommands()`, `getStatusItems()`) without touching internal host DOM selectors.
- **Versioned `AnalyzerPolicyV1` Static Analysis Contract**: Formalizes the static verification contract with machine-readable rule IDs (`EXA-*`), structured diagnostics (`--policy`, `--format json|text`), single-source-of-truth safe export MIME allowlists, and deterministic cross-module verification across `@extenra/sdk` and the staged host runtime.
- **Defense-in-Depth Isolation & Trust Revocation Hardening**: Strengthens immediate runtime teardown upon trust revocation, full-chain no-follow filesystem and symlink/junction confinement, prototype-pollution-resistant host/Remote Web bridges, and WCAG AA accessibility verified in live Electron Chromium.

## Security

- **Immediate Trust Revocation & Lifecycle Cleanup**: Revoking an addon's trust immediately disposes active main-process hooks, removes renderer registrations, and denies subsequent privileged IPC requests without waiting for an application restart.
- **Stronger Static Analysis & Host-Bundle Verification**: Tightened AST verification across indirect call forwarding, container/prototype aliasing, executable `Blob`/`File` URL creation, and zero-dependency staged runtime checks, while preserving compatibility for standard addon patterns.
- **Filesystem & Supply-Chain Integrity Guards**: Enforced strict no-follow regular-file and ancestor-directory verification across addon stores, durable plugin storage, host self-updaters, and launcher paths; checksum verifiers and trusted-source policies now fail closed on empty or malformed entries.
- **Renderer, Remote Web & Test Harness Secret Isolation**: Hardened isolated-world primordial capture, closed Shadow DOM encapsulation, `TrustedTypes` policy handling, thenable/prototype isolation, and automatic masking of password fields and sensitive prompt defaults in `TestHarnessV1` DTO snapshots.

## Added

- **`TestHarnessV1` Public Contract (`@extenra/sdk`)**:
  - Added public inspection and interaction methods on `createTestHost()` for Tier-1 toasts, Tier-2 dialogs and declarative overlays, registered commands, status items, and host error telemetry, with TypeScript declarations and Desktop/Remote Web parity.
  - Added browser-compatible test harness bundle export (`@extenra/sdk/test-harness-browser`) and strict deep-frozen DTO snapshots.
- **`AnalyzerPolicyV1` Public Contract (`@extenra/sdk` & `ag-addon`)**:
  - Added versioned policy metadata (`POLICY_VERSION = 1`, `POLICY_REVISION = '1.0'`), cataloged `EXA-*` rule IDs, structured diagnostic output (`ag-addon check --policy 1 --format json|text`), and shared safe export MIME allowlists across SDK and runtime.
  - Added explicit `ag-addon check` and `ag-addon dev` watch-state reporting when static verification fails.
- **Live Chromium UI/UX & Accessibility Verification**:
  - Added real Electron Chromium E2E coverage verifying closed Shadow DOM contrast in dark and light themes, inline Settings header/body layout and scrolling, focus-trap immunity across disabled/non-focusable controls, keyboard navigation, and Remote Web drawer focus restoration.

## Changed

- **Renderer & Settings UI Polish**:
  - Improved dark/light theme contrast tokens, native `color-scheme` and `<select>` option readability, inline settings pane flex layout and scrolling, and roving `tabindex` behavior on disabled tabs.
  - Hardened Remote Web drawer focus management so `Escape` reliably restores focus to the active sidebar navigation entry or floating launcher pill.
- **Main Runtime & CLI Reliability**:
  - Improved lock rollback and cleanup resilience across atomic writes, backup pruning, and update handoff reconciliation.
  - Refined cross-module static analysis convergence and memoization for predictable verification latency on large multi-file addons.

## Fixed

- Fixed cases where inline Settings pages could lose scrollable body height or expose unintended element lookup access outside the active surface.
- Fixed nested Shadow DOM focus tracking, modifier-key propagation on status items (`Shift+Click`), and non-tab sidebar caption click handling in the built-in Settings Addon Manager UI.
- Fixed Remote Web storage hydration, manifest version validation, and `TrustedTypes` policy initialization under modified global prototypes.
- Fixed edge cases in host CLI argument validation, in-memory update manager state transitions, and TypeScript declaration / runtime export parity in `@extenra/sdk`.

## Upgrade & Compatibility

- **Runtime requirement**: Node.js `>= 24.0.0`, `AddonManifest.v4` (`schemaVersion: 4`).
- **Breaking Changes**: None for `AddonManifest.v4` / `AddonContextV3` addons. Addon test suites previously querying internal host Shadow DOM selectors should migrate to the public `TestHarnessV1` APIs on `createTestHost()`.
- **In-app Host Self-Update**: Supported directly from `v6.0.x` releases.
- **CLI Upgrade**: Close the host application and run `npx -y @extenra/host@6.1.0 --upgrade`.
- **SDK Upgrade**: Update addon dev dependencies to `@extenra/sdk@6.1.0`.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v6.0.4...v6.1.0

---

# 한국어

[English](#extenra-v610-release-notes) | **한국어** · [릴리즈 목록](https://github.com/jaeseongs95/extenra/blob/v6.1.0/docs/releases/README.ko.md)

- **버전**: `6.1.0`
- **배포일**: `2026-12-27`
- **런타임 `buildSha8`**: `c2dc5d0c` (`78`개 파일)
- **호스트 라이브러리 (`antigravity-remote-host.lib.js`) SHA-256**: `c95a52216561dc1b452d827bf99f27a30fbd30a54fcc4a8696e40d914f1182c1`
- **유형**: 마이너 릴리즈 (`TestHarnessV1`·`AnalyzerPolicyV1` 완전 인터페이스 계약 도입, 심층 보안·격리 강화, 실브라우저 Chromium UI/UX 및 접근성 개선)

## 핵심 요약

Extenra `v6.1.0`은 호스트 프레임워크와 애드온 소비자 사이의 남은 계약 경계를 닫아 버전화된 공개 **테스트 하네스 계약(`TestHarnessV1`)**과 **정적 분석 정책 계약(`AnalyzerPolicyV1`)**을 정식 도입하고, 메인 런타임·파일시스템·원격 웹·렌더러 전반의 격리 및 접근성 보장을 한층 강화한 릴리즈입니다.

## 핵심 변경사항

- **공개 `TestHarnessV1` 테스트 계약**: 애드온 테스트가 호스트 내부 DOM 셀렉터에 의존하지 않고도 닫힌 Shadow DOM 토스트, 확인/입력 다이얼로그, 선언형 오버레이, 등록된 명령, 상태바 항목을 동결·마스킹된 공개 API(`getToasts()`, `getDialogs()`, `respondDialog()`, `getOverlays()`, `triggerOverlayNode()`, `getCommands()`, `getStatusItems()`)로 조회·조작할 수 있습니다.
- **버전화된 `AnalyzerPolicyV1` 정적 분석 계약**: 기계 판독 가능한 규칙 ID(`EXA-*`), 구조화 진단 출력(`--policy`, `--format json|text`), SDK·런타임 단일 진실(SSOT) 안전 내보내기 MIME 허용 목록 및 결정적 교차 모듈 정적 검증을 표준 계약으로 고정했습니다.
- **심층 방어 격리 및 신뢰 철회 강화**: 애드온 신뢰 해제 시 활성 훅·렌더러·특권 IPC의 즉시 회수, 전체 상위 경로 무추적 파일시스템 격리, 프로토타입 오염 내성 호스트/원격 웹 브리지 및 실제 Electron Chromium 기반 WCAG AA 접근성 검증을 적용했습니다.

## 보안 강화

- **신뢰 철회 시 즉시 런타임 회수**: 애드온 신뢰를 해제하면 호스트 앱 재시작을 기다리지 않고 활성 메인 프로세스 훅, 렌더러 등록 및 후속 특권 IPC 요청이 즉시 정리·차단됩니다.
- **정적 분석 및 호스트 번들 검증 강화**: 간접 호출 전달, 컨테이너·프로토타입 별칭, 실행 가능 `Blob`/`File` URL 생성 및 무의존성 스테이징 런타임 검증의 정적 분석 범위를 넓히면서 정상 애드온 패턴과의 호환성을 유지했습니다.
- **파일시스템 및 공급망 무결성 보호**: 애드온 저장소, 영구 플러그인 스토리지, 호스트 자가 업데이터 및 런처 경로 전반에 무추적 정규 파일·상위 디렉터리 검증을 강제하고, 체크섬 파일과 신뢰 소스 정책의 비어 있거나 잘못된 항목을 fail-closed로 거부합니다.
- **렌더러·원격 웹·테스트 하네스 비밀 격리**: 격리 월드 원시 API 캡처, 닫힌 Shadow DOM 캡슐화, `TrustedTypes` 정책 처리, thenable/프로토타입 격리 및 `TestHarnessV1` DTO 스냅샷 내 비밀번호 필드·민감 기본값 자동 마스킹을 강화했습니다.

## 신규 기능

- **`TestHarnessV1` 공개 계약 (`@extenra/sdk`)**:
  - `createTestHost()`에 Tier-1 토스트, Tier-2 다이얼로그·선언형 오버레이, 등록 명령, 상태 항목, 오류 기록을 조회·상호작용하는 공개 API와 TypeScript 선언, 데스크톱/원격 웹 패리티를 추가했습니다.
  - 브라우저 호환 테스트 하네스 번들(`@extenra/sdk/test-harness-browser`)과 깊은 동결(deep-frozen) DTO 스냅샷을 제공합니다.
- **`AnalyzerPolicyV1` 공개 계약 (`@extenra/sdk` 및 `ag-addon`)**:
  - 버전화된 정책 메타데이터(`POLICY_VERSION = 1`, `POLICY_REVISION = '1.0'`), 규칙 카탈로그(`EXA-*`), 구조화 진단 출력(`ag-addon check --policy 1 --format json|text`) 및 SDK·런타임 공용 안전 내보내기 MIME 허용 목록을 추가했습니다.
  - `ag-addon dev` 감시 모드에서 정적 검증 실패 상태를 명확히 반영하도록 개선했습니다.
- **실브라우저 Chromium UI/UX 및 접근성 E2E 검증**:
  - 실제 Electron Chromium 환경에서 다크/라이트 테마 대비, 인라인 설정 헤더·본문 레이아웃 및 스크롤, 비활성·비포커스 요소 포커스 트랩 방지, 키보드 순회 및 원격 웹 드로어 포커스 복원을 자동 검증합니다.

## 개선 및 변경

- **렌더러 및 설정 UI 다듬기**:
  - 다크/라이트 테마 대비 토큰, 네이티브 `color-scheme` 및 `<select>` 옵션 가독성, 인라인 설정 패널의 유연 레이아웃·스크롤 및 비활성 탭의 roving `tabindex` 동작을 개선했습니다.
  - 원격 웹 드로어에서 `Escape` 키 입력 시 사이드바 네비게이션 버튼 또는 플로팅 런처 필로 포커스가 일관되게 복원되도록 보강했습니다.
- **메인 런타임 및 CLI 안정성**:
  - 원자적 쓰기, 백업 정리 및 업데이트 핸드오프 복구 과정의 잠금 롤백과 정리 복원력을 높였습니다.
  - 대규모 다중 파일 애드온에서도 일관된 분석 속도를 유지하도록 교차 모듈 정적 분석 수렴성과 메모이제이션을 다듬었습니다.

## 버그 수정

- 인라인 설정 페이지에서 본문 스크롤 높이가 줄어들거나 활성 표면 외부 요소 조회가 허용될 수 있던 문제를 수정했습니다.
- 내장 설정 애드온 관리자 UI의 중첩 Shadow DOM 포커스 추적, 상태 항목 보조 키(`Shift+Click`) 전달 및 비탭 사이드바 캡션 클릭 처리를 수정했습니다.
- 전역 프로토타입이 변경된 환경에서의 원격 웹 저장소 복원, 매니페스트 버전 검증 및 `TrustedTypes` 정책 초기화 동작을 보완했습니다.
- 호스트 CLI 인자 검증, 인메모리 업데이트 매니저 상태 전이 및 `@extenra/sdk` TypeScript 선언과 런타임 export 간 불일치를 수정했습니다.

## 업그레이드 및 호환성 안내

- **요구 환경**: Node.js `>= 24.0.0`, `AddonManifest.v4` (`schemaVersion: 4`).
- **호환성 변경 사항**: `AddonManifest.v4` / `AddonContextV3` 애드온에 대한 파괴적 변경은 없습니다. 기존에 호스트 내부 Shadow DOM 셀렉터를 직접 조회하던 애드온 테스트는 `createTestHost()`의 공개 `TestHarnessV1` API로 전환하는 것을 권장합니다.
- **인앱 호스트 자가 업데이트**: 기존 `v6.0.x` 환경에서 바로 업데이트할 수 있습니다.
- **CLI 업그레이드**: 호스트 앱 종료 후 `npx -y @extenra/host@6.1.0 --upgrade` 실행.
- **SDK 업그레이드**: 애드온 개발 의존성을 `@extenra/sdk@6.1.0`으로 업데이트.
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v6.0.4...v6.1.0
