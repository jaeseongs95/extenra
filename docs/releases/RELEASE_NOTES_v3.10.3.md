# Extenra v3.10.3 (2026-12-07)

Security, parser compatibility, and developer experience release strengthening plugin directory confinement across the Desktop host and `@extenra/sdk` CLI, hardening static verification soundness and linear-time regular expression evaluation, and aligning quickstart documentation and E2E test determinism.

## Highlights

- **End-to-End Plugin Directory Confinement**: Both host administration state inspection and `@extenra/sdk` project scaffolding now enforce canonical identifier validation, no-follow symlink/junction checks, and realpath boundary containment before any directory read, hash computation, or scaffold file write.
- **Hardened `@extenra/sdk` Parser & Static Verification Soundness**: Added context-sensitive ES2023+ syntax tracking and broader standard language compatibility in the zero-dependency fallback parser alongside conservative fixed-point widening, recursive scope binding checks, linear-time regular expression guards, and deeper static evaluation across both Acorn and fallback modes.
- **Quickstart Alignment & Deterministic E2E Verification**: Updated root quickstart CLI commands to match the published SDK entry script and migrated Electron E2E modal/popover dismissal waits to condition-based polling for deterministic execution under parallel load.

## Security

- **Strict Host & SDK Path Boundary Enforcement**: Enforced canonical plugin identifier validation and realpath boundary containment across host state inspection and SDK scaffolding/packaging paths so external filesystem targets and linked subdirectories fail closed before reads or writes.
- **Linear-Time Regular Expression Safety (`@extenra/sdk`)**: Restricted static regular expression evaluation inside the SDK analyzer to verified linear-time patterns, preventing catastrophic backtracking delays during verification of untrusted addon sources.
- **Sound Static Verification Across Language Constructs (`@extenra/sdk`)**: Expanded fixed-point convergence widening, recursive deferred-scope propagation, container mutation tracking, standard decoder/prototype evaluation, and context-sensitive syntax parsing consistently across both Acorn and zero-dependency fallback modes while maintaining zero false positives on production minified bundles.
- **Security Policy**: Supported security updates apply to the `3.10.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.10.3/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.10.3/SECURITY.ko.md)).

## Fixed

- **Modern ECMAScript Syntax Compatibility (`@extenra/sdk`)**: Enabled ES2019+ string line separators, ES2022 string module export/import names, astral Unicode identifiers, and strict generator/async context tracking in the zero-dependency fallback parser to maintain 1:1 parity with Acorn.
- **Quickstart CLI Entry Command**: Fixed root English and Korean README quickstart examples to reference `./packages/sdk/bin/ag-addon.js`.
- **Deterministic Electron E2E Synchronization**: Replaced fixed timeout waits in Electron real-runtime overlay dismissal checks with animation-frame focus settlement and condition polling to eliminate intermittent parallel-load test flakes.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.10.2...v3.10.3

---

# Extenra v3.10.3 (한국어)

배포일: 2026-12-07

데스크톱 호스트와 `@extenra/sdk` CLI의 플러그인 디렉터리 경로 격리를 보강하고, `@extenra/sdk` 무의존성 폴백 파서 호환성·선형 시간 정규식 보호·정적 검증 건전성을 강화하며, 퀵스타트 문서와 E2E 테스트 결정론성을 정비한 보안·안정성 릴리즈입니다.

## 핵심 변경사항

- **종단 간 플러그인 디렉터리 경로 격리 강화**: 데스크톱 호스트 상태 조회와 `@extenra/sdk` 스캐폴딩/패키징 경로 전반에 정규 플러그인 식별자 검증, 무추적 심볼릭 링크·정션 차단 및 `realpath` 경계 검증을 일관 적용해 읽기·해시 계산·파일 생성 이전 단계에서 외부 경로 접근을 선차단합니다.
- **`@extenra/sdk` 파서 호환성 및 정적 검증 건전성 고도화**: 무의존성 폴백 파서에 문맥 인식 ES2023+ 구문 추적과 최신 표준 문법 지원을 추가하고, 단일 의미 분석기에 고정점 미수렴 보수적 확대, 재귀적 스코프 바인딩 검증, 선형 시간 정규식 보호 및 표준 내장 변환 평가를 Acorn·폴백 양 모드 동일하게 확장했습니다.
- **퀵스타트 CLI 경로 정렬 및 결정적 E2E 검증**: 루트 영/한 README의 퀵스타트 명령을 실제 SDK 진입 스크립트 경로로 통일하고, Electron 실런타임 E2E 테스트의 오버레이 닫기 대기를 조건 기반 폴링으로 전환해 병렬 부하에서의 비결정적 실패를 제거했습니다.

## 보안 강화

- **호스트 및 SDK 경로 경계 일관 강제**: 호스트 상태 조회와 SDK 초기화·빌드 경로에서 비정규 식별자, 예약 장치명, 심볼릭 링크·NTFS 정션 및 루트 외부 경로를 사전 차단하여 모든 파일 읽기·쓰기가 허용 디렉터리 내부로 격리되도록 보장합니다.
- **선형 시간 정규식 안전성 보장 (`@extenra/sdk`)**: SDK 정적 분석기의 정규식 평가 경로가 선형 시간으로 검증된 안전 패턴만 실행하도록 제한하여 비신뢰 애드온 검증 시 과도한 백트래킹 지연을 방지합니다.
- **양 모드 정적 검증 건전성 확대 (`@extenra/sdk`)**: 고정점 수렴 상한 초과 시 보수적 전파, 지연 실행 스코프의 재귀 바인딩 검증, 컨테이너 변이 추적, 표준 디코더·프로토타입 호출 평가 및 문맥 민감 파싱을 Acorn과 무의존성 폴백 모드 양쪽에 동일 적용하면서도 축소 프로덕션 번들 오탐 0건을 유지했습니다.
- **보안 정책**: `3.10.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.10.3/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.10.3/SECURITY.ko.md)).

## 버그 수정

- **최신 ECMAScript 문법 호환성 보강 (`@extenra/sdk`)**: 무의존성 폴백 파서가 ES2019+ 문자열 줄 구분자, ES2022 문자열 모듈 이름, 아스트랄 유니코드 식별자 및 제너레이터·비동기 문맥 규칙을 Acorn과 1:1 동등하게 처리하도록 개선했습니다.
- **퀵스타트 CLI 진입 명령 수정**: 루트 영문·한글 README의 퀵스타트 명령을 실제 존재하는 `./packages/sdk/bin/ag-addon.js` 경로로 수정했습니다.
- **Electron E2E 테스트 결정론성 개선**: 실런타임 Electron E2E 테스트의 고정 시간 대기를 애니메이션 프레임 정착 및 조건 폴링으로 교체하여 병렬 실행 환경의 간헐적 실패를 제거했습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.10.2...v3.10.3
