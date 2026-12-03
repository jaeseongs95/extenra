# Extenra v3.9.7 (2026-12-03)

Patch release completing fail-closed filesystem guards across main-process loaders and port allocation persistence, hardening isolated-world descriptor creation, introducing function-scoped variable isolation with expanded syntax parity in `@extenra/sdk` so minified addon bundles scan without false positives, and stabilizing responsive overlay placement across platforms.

## Security

- **Pre-Resolution Entry & Ancestor Confinement**: Enforced platform path validation, ancestor directory link checks, and no-follow regular-file verification prior to filesystem path resolution in trusted main-hook loading, unified renderer script checks directly inside the verified reader without prior existence probes, and wrapped remaining filesystem stat and ancestor checks in the loopback port allocator so permission errors fail closed with full disk and memory rollback.
- **Isolated-World Descriptor Hardening**: Switched array-append descriptors in section-action batching to null-prototype descriptor objects so property-descriptor creation remains resilient against prototype accessor tampering.
- **Scoped Static Analysis & Syntax Parity (`@extenra/sdk`)**: Isolated per-function and catch-clause bindings with parameter shadowing across both Acorn AST and fallback lexer modes, added conservative exception-block tracking, automatic semicolon line-break boundary handling, compound assignment and conditional/logical expression evaluation, and broadened static character/array-join resolution across both scanner modes.
- **Security Policy**: Supported security updates apply to the `3.9.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.7/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.7/SECURITY.ko.md)).

## Highlights

- **Zero False Positives on Minified Addon Bundles**: Per-function scope restoration and parameter shadowing in `@extenra/sdk` prevent single-character minified parameter names from colliding with unrelated string bindings while preserving detection of dynamic string sinks.
- **Deterministic Responsive Modal Placement**: Hardened viewport boundary rounding and added immediate post-layout convergence in overlay placement so tall dialogs stay cleanly inside mobile viewport insets across Windows and Linux.
- **Documentation & Test Hygiene**: Synchronized isolated E2E test paths across English and Korean test-case documentation, tightened cross-platform symlink subtest skip reporting, and ensured zero temporary file residue after unit test runs.

## Fixed

- **Static Scanner Compatibility**: Resolved false positives on minified addon bundles where callback parameters shared short names with string literals in separate functions, and prevented array literals in the fallback scanner from being misclassified as computed member accesses.
- **Overlay Viewport Fit**: Prevented bottom-edge overflow when dynamic modal content expands immediately after mount on compact mobile viewports.
- **Reference Documentation**: Corrected the isolated runtime E2E script path in both English and Korean test-case reference tables.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.6...v3.9.7

---

# Extenra v3.9.7 (한국어)

배포일: 2026-12-03

메인 프로세스 로더 및 포트 할당 영속화의 사전 경로 격리 보장을 완성하고, 격리 월드 디스크립터 생성 안전성을 강화했으며, 축소 번들 오탐을 제거하는 함수 스코프 격리 및 확장 구문 일관성을 `@extenra/sdk` 정적 스캐너에 도입하고 플랫폼 전반의 반응형 오버레이 경계 배치를 안정화한 패치 릴리즈입니다.

## 보안 강화

- **사전 경로 검증 및 조상 디렉터리 격리 완성**: 신뢰 메인 훅 모듈 로딩 시 파일시스템 경로 해석 이전에 플랫폼 안전 경로·조상 디렉터리 링크·무추적 정규 파일 검증을 강제하고, 렌더러 스크립트 주입 경로의 사전 존재 확인을 제거해 검증 리더로 일원화했으며, 루프백 포트 할당기의 모든 파일 상태 및 조상 디렉터리 검사에 fail-closed 오류 포착과 디스크·메모리 보상 롤백을 적용했습니다.
- **격리 월드 디스크립터 보호 강화**: 섹션 액션 배치 처리의 안전 배열 추가 연산이 `null`-프로토타입 디스크립터 객체를 사용하도록 변경하여 프로토타입 접근자 오염 환경에서도 안정적으로 동작하도록 보강했습니다.
- **스코프 격리 정적 분석 및 구문 일관성 강화 (`@extenra/sdk`)**: Acorn AST와 무의존성 폴백 렉서 양쪽에서 함수·예외 절 스코프 격리와 매개변수 섀도잉을 적용하고, 예외 블록 보수적 분기 추적·줄바꿈 문장 경계(ASI)·복합 대입 및 조건/논리 표현식 평가·정적 문자/배열 결합 해석을 양 모드에서 일치시켰습니다.
- **보안 정책**: `3.9.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.7/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.7/SECURITY.ko.md)).

## 핵심 변경사항

- **축소 애드온 번들 오탐 제거**: `@extenra/sdk`에 함수 스코프 복원 및 매개변수 섀도잉을 적용해 축소 번들의 단문자 매개변수가 다른 스코프의 문자열과 충돌하는 오탐을 없애면서도 동적 문자열 싱크 탐지력을 유지합니다.
- **반응형 모달 뷰포트 배치 안정화**: 오버레이 배치 엔진의 상·하단 경계 반올림을 보강하고 레이아웃 반영 직후 재수렴 단계를 추가해 모바일 뷰포트에서 긴 모달이 하단 여백을 넘지 않도록 보장합니다.
- **문서 및 테스트 정비**: 영·한 테스트 케이스 문서의 격리 E2E 경로를 실제 파일 위치와 동기화하고, 크로스 플랫폼 심볼릭 링크 하위 테스트의 명시적 건너뜀 기록과 임시 산출물 완전 정리를 보강했습니다.

## 버그 수정

- **정적 스캐너 호환성 수정**: 다른 함수 스코프의 문자열 리터럴과 짧은 매개변수 이름이 겹칠 때 정상 축소 애드온 번들이 거부되던 오탐과, 폴백 스캐너가 배열 리터럴을 계산 프로퍼티로 오분류하던 문제를 수정했습니다.
- **모바일 오버레이 하단 경계 수정**: 마운트 직후 모달 본문이 확장될 때 소형 뷰포트 하단 여백을 미세하게 초과할 수 있던 배치 오차를 수정했습니다.
- **레퍼런스 문서 경로 수정**: 영문·한글 테스트 케이스 문서의 격리 런타임 E2E 스크립트 경로 표기를 실제 위치로 동기화했습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.6...v3.9.7
