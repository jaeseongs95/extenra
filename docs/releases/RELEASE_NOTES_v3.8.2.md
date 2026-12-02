# Extenra v3.8.2 (2026-12-02)

Defense-in-depth hardening and Windows long-path reliability release across the Extenra host runtime, update manager, installer, renderer I/O layer, and `@extenra/sdk`.

## Highlights

- **Explicit Host Approval for Trusted Addon Updates**: Trusted plugin updates now require explicit host approval rather than unattended self-update execution, paired with full-schema manifest permission-change detection across config bridges, numeric loopback targets, DOM/event/storage scopes, UI surfaces/slots, and isolation policies.
- **Primordial-Safe Browser I/O & Gesture Verification**: Replaced shared-world built-in prototype and `instanceof` checks in renderer export validation and user-gesture verification with captured primordial operations and zero-prototype allowlist tables.
- **Hardened Configuration Reads, Install Locks & SDK Checks**: Enforced symlink-free regular-file and size validation on bridge and trust-policy configuration reads, in-lock collision and downgrade re-validation during addon installation, broader static analysis coverage in `ag-addon check`, and tighter thin-shim variable allocation for long Windows paths.

## Security & Hardening

- **Full-Schema Permission Expansion Detection & Trusted Update Gating**: Expanded `detectManifestPermissionExpansion()` to audit nested config-bridge descriptors (`scopeId`, `access`), numeric `localLoopback` ports, `dom`, `events`, `storage`, `ui`, `uiSlots`, `isolation`, and object-shaped `secrets`/`services` blocks alongside backward-compatible legacy fields. `requestPluginSelfUpdate()` now rejects unattended updates for `trusted` plugins with explicit host-approval guidance.
- **Prototype-Resilient Renderer Guardrails**: Updated renderer export allowlists, filename checks, and `hasActiveUserGesture()` to use captured primordial functions and char-code loops instead of `Set.prototype`, `RegExp.prototype`, `String.prototype`, or `instanceof`.
- **No-Follow File & Lock Re-Validation**: Replaced existence pre-checks in bridge configuration helpers and trust-policy loading with no-follow file-type verification and a bounded policy size limit, and re-validated target install collision and downgrade rules inside the cross-process plugin synchronization lock.
- **SDK Static Analysis Enhancements**: Updated `ag-addon check` to unwrap comma-sequence expressions across AST checks and to inspect computed timer calls and nested/parameter destructuring in the token fallback pass.

## Fixed

- **Long-Path Thin Loader Shim Headroom**: Replaced multi-character internal shim binding names with compact single-character allocators and improved directory-prefix scoring so generated entry shims remain strictly under the 4096-byte budget even on deep Windows workspace paths.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.8.1...v3.8.2

---

# Extenra v3.8.2 (한국어)

배포일: 2026-12-02

Extenra 호스트 런타임, 업데이트 관리자, 설치기, 렌더러 I/O 계층 및 `@extenra/sdk` 전반의 심층 방어(defense-in-depth)와 Windows 긴 경로 안정성을 강화한 릴리즈입니다.

## 핵심 변경사항

- **신뢰 애드온 업데이트의 호스트 명시 승인 의무화 및 권한 확장 검사 보강**: `trusted` 등급 애드온의 무인 자체 업데이트를 차단하고 호스트 승인을 요구하도록 변경했으며, config bridge·숫자형 루프백 포트·DOM/이벤트/스토리지·UI/슬롯·격리 정책 등 전체 매니페스트 스키마 기준의 권한 상승 감지를 적용했습니다.
- **원형 함수(Primordial) 기반 브라우저 I/O 및 사용자 제스처 검증**: 렌더러 내보내기 허용 목록 검사와 사용자 제스처 확인에서 공유 실행 컨텍스트의 프로토타입 변경이나 `instanceof` 변조에 영향을 받지 않도록 캡처된 내장 연산과 문자 코드 기반 검증으로 교체했습니다.
- **구성 파일 심볼릭 링크 차단·설치 잠금 재검증·SDK 정적 검사 및 얇은 로더 심 압축 개선**: 브리지 및 신뢰 정책 파일 읽기 시 심볼릭 링크 비추적 정규 파일·크기 제한을 적용하고, 플러그인 설치 시 동기화 락 내부에서 충돌 및 다운그레이드를 재검증하며, SDK 정적 분석 범위와 긴 Windows 경로에서의 4KB 미만 로더 심 압축 여유를 개선했습니다.

## 보안 및 안정성 강화

- **전체 스키마 기준 권한 변경 감지 및 신뢰 업데이트 게이트**: `detectManifestPermissionExpansion()`이 레거시 필드는 물론 `scopeId`/`access` 기반 `configBridge`, 숫자형 `localLoopback` 포트, `dom`, `events`, `storage`, `ui`, `uiSlots`, `isolation` 및 객체형 `secrets`/`services` 권한 확장을 모두 탐지하도록 보강했습니다. 또한 `requestPluginSelfUpdate()`는 `trusted` 애드온의 무인 자체 업데이트를 거부하고 호스트 승인을 요구합니다.
- **프로토타입 변조 내성 강화**: 브라우저 내보내기 파일명·MIME 허용 목록 검사 및 `hasActiveUserGesture()`가 `Set.prototype`, `RegExp.prototype`, `String.prototype`, `instanceof`에 의존하지 않고 캡처된 원형 함수와 null-프로토타입 조회 테이블을 사용하도록 개선했습니다.
- **정규 파일·락 경계 검증 강화**: 원격 브리지 설정 및 신뢰 정책 파일 읽기에서 사전 존재 여부 확인 대신 심볼릭 링크 비추적 정규 파일 검사 및 크기 상한을 적용했으며, GitHub 애드온 설치 시 프로세스 간 동기화 락 내부에서 기존 설치 충돌과 버전 다운그레이드 검사를 다시 수행하도록 보강했습니다.
- **SDK 정적 검사 범위 확대**: `ag-addon check`가 AST 검사에서 시퀀스(쉼표) 표현식을 풀어서 추적하고, 토큰 폴백 검사에서도 계산된 타이머 호출과 중첩·매개변수 구조 분해 패턴을 탐지하도록 개선했습니다.

## 버그 수정

- **긴 Windows 경로에서 얇은 로더 심 4KB 예산 여유 확보**: 로더 심 내부 변수 할당을 단일 문자 식별자 중심으로 컴팩트화하고 디렉터리 접두사 점수 계산을 개선하여, 긴 Windows 작업 경로에서도 생성되는 엔트리 심이 4096바이트 미만으로 유지되도록 수정했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.8.1...v3.8.2
