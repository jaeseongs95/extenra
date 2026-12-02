# Extenra v3.8.3 (2026-12-02)

Follow-up defense-in-depth hardening release expanding runtime isolation guarantees, update manifest boundary checks, host configuration path verification, and `@extenra/sdk` static analysis coverage.

## Highlights

- **Strengthened Isolated Browser Runtime Guarantees**: Hardened renderer I/O size measurement, user-gesture validation, and download dispatch paths against shared execution-context interference in live host environments.
- **Expanded Manifest Boundary Coverage**: Added update diffing checks across addon compatibility targets, surface restrictions, isolation properties, and UI slot scope/anchor changes.
- **Broader SDK Static Check & Host Configuration Path Guards**: Extended `ag-addon check` detection across additional indirect invocation forms and enforced ancestor-directory path verification for host bridge and trust configuration files.

## Security & Hardening

- **Tamper-Resilient Renderer Export & Gesture Runtime**: Pinned browser export creation, anchor attribute/click invocation, UTF-8 byte-length counting, and active-gesture verification to host-captured primitives when running inside a live browser window.
- **Complete Manifest Update Diffing**: Broadened manifest upgrade verification to cover compatibility surface expansions, excluded-profile removals, isolation namespace/channel changes, and slot scope or anchor changes.
- **Ancestor Directory Validation for Host Config Reads/Writes**: Added parent-directory regular-directory verification prior to reading or writing host bridge and trust configuration files.
- **SDK Static Analysis Enhancements**: Improved both AST and fallback inspection passes in `ag-addon check` to flag additional alias, member-access, and indirect invocation patterns while keeping benign code free of false positives.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.8.2...v3.8.3

---

# Extenra v3.8.3 (한국어)

배포일: 2026-12-02

실제 호스트 브라우저 컨텍스트에서의 격리 보장, 애드온 매니페스트 업그레이드 경계 검사, 호스트 구성 파일 경로 검증 및 `@extenra/sdk` 정적 분석 범위를 한층 보강한 후속 보안 강화 릴리즈입니다.

## 핵심 변경사항

- **실제 브라우저 컨텍스트 내보내기·제스처 검증 격리 강화**: 호스트 창 실행 환경에서 파일 크기 계산, 사용자 제스처 확인 및 다운로드 트리거 경로가 공유 컨텍스트 변조에 영향받지 않도록 호스트 캡처 프리미티브 기반으로 고정했습니다.
- **매니페스트 업그레이드 경계 감지 확대**: 애드온 업데이트 시 호환성 대상·서피스 범위 확장, 제외 프로필 축소, 격리 식별자 및 UI 슬롯 범위·앵커 변경을 모두 감지하도록 보강했습니다.
- **SDK 정적 검사 및 호스트 구성 상위 경로 검증 보강**: `ag-addon check`의 간접 호출 및 별칭 탐지 범위를 넓히고, 호스트 브리지 및 신뢰 정책 구성 파일의 상위 디렉터리 경로 안전성 검사를 추가했습니다.

## 보안 및 안정성 강화

- **변조 내성 렌더러 내보내기·제스처 런타임**: 라이브 브라우저 창에서 동작할 때 내보내기 생성, 다운로드 요소 속성/클릭 실행, UTF-8 바이트 길이 계산 및 사용자 제스처 확인이 초기화 시점의 호스트 프리미티브만 사용하도록 강화했습니다.
- **매니페스트 변경 감지 범위 보완**: 업데이트 매니페스트 비교 시 호환 서피스 확장, 제외 대상 제거, 격리 네임스페이스·채널 접두사 변경 및 슬롯 범위·앵커 변경까지 확장으로 식별합니다.
- **구성 파일 상위 디렉터리 경로 검증**: 호스트 브리지 및 신뢰 정책 파일을 읽거나 쓸 때 대상 파일뿐 아니라 상위 디렉터리 계층도 정규 디렉터리인지 사전 검증하도록 보강했습니다.
- **SDK 정적 검사 정밀도 향상**: `ag-addon check`의 AST·폴백 검사기 모두에서 추가적인 간접 호출 및 멤버 접근 패턴을 차단하고 정상 코드 오탐이 없도록 검증했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.8.2...v3.8.3
