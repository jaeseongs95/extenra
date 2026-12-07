# Extenra v4.0.1 (2026-12-07)

Maintenance and security hardening release for the `4.0.x` line strengthening isolated-world and Remote Web primordial resilience, fail-fast Node.js `>= 24.0.0` CLI startup guards, `@extenra/sdk` static verification and zero-dependency fallback parser accuracy, and 1:1 JSDoc and TypeScript declaration contract parity.

## Security

- **Isolated-World & Remote Web Primordial Isolation**: Hardened renderer-loaded URL validation, declarative UI tree validation, modal portal stack handling, and Remote Web userscript globals capture to rely strictly on load-time captured primordials and safe iteration without invoking runtime-mutable global or prototype methods.
- **Own-Property Host Administration Lookups**: Restricted plugin trust approval, preference, update cache, and live-state dictionary lookups in desktop host administration services to own properties, preventing prototype-chain property shadowing.
- **`@extenra/sdk` Static Verification & Fallback Parser Hardening**:
  - Expanded static sink analysis coverage across multi-branch value coercion, bound-callable invocation patterns, nested container mutations, large-container overflow tracking, and modern regular-expression flags while preserving zero false positives on real minified plugin bundles.
  - Tightened linear-time regular-expression safety enforcement for nested groups and repeated alternations during static evaluation.
  - Hardened the zero-dependency ES2023+ fallback parser to reject non-binding syntax in lexical declarations and destructuring/arrow parameter targets consistently with strict ECMAScript parsing.

## Fixed

- **Fail-Fast Node.js `>= 24.0.0` CLI Guards**: Deferred downstream module loading in both the Extenra host CLI and `@extenra/sdk` CLI until after runtime version verification passes, tightened SemVer major-version boundary parsing, and ensured `ERR_UNSUPPORTED_NODE_VERSION` is reported consistently on `stderr`.
- **JSDoc & `@extenra/sdk` Type Contract Parity**: Corrected `@typedef`, `@param`, and `@returns` annotations across core policies, main-process services, adapters, build scripts, and `@extenra/sdk` (including `packages/sdk/index.d.ts`) so documented signatures and return shapes match runtime behavior 1:1.
- **Deterministic Archive Verification Tests**: Replaced asynchronous archive-stream creation in update-survival verification fixtures with deterministic synchronous generation to eliminate intermittent parallel-test flakiness.

## Changed

- **Reusable Addon Release Workflow Template**: Updated the pinned `@extenra/sdk` version in the reusable GitHub Actions addon release template to `4.0.1`.
- **Documentation Synchronization**: Updated CLI version examples in English and Korean getting-started guides and release note archives for `v4.0.1`.

## Upgrading & Verification

- Ensure your environment is running **Node.js `>= 24.0.0`**, then upgrade an existing desktop installation:

```bash
node -v
node ./bin/addon-host.js --upgrade
```

- Restart the desktop host application after upgrading, then rebuild connected Remote Web bundles:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v4.0.0...v4.0.1

---

# Extenra v4.0.1 (한국어)

배포일: 2026-12-07

격리 월드(Isolated World) 및 원격 웹(Remote Web) 원시 참조 보호, Node.js `>= 24.0.0` CLI fail-fast 시작 가드, `@extenra/sdk` 정적 검증 및 무의존성 폴백 파서 정확도, 그리고 전 계층 JSDoc 및 TypeScript 선언 파일(`index.d.ts`) 1:1 계약 정합성을 강화한 `4.0.x` 유지보수·보안 강화 릴리즈입니다.

## 보안 강화

- **격리 월드 및 원격 웹 원시 참조 격리**: 렌더러에 함께 번들되는 URL 검증, 선언형 UI 트리 검증, 모달 포털 스택 처리, 원격 웹 유저스크립트 전역 캡처 계층이 실행 중 변조 가능한 전역·프로토타입 메서드를 호출하지 않고 로드 시점 원시 참조와 안전한 순회 로직만 사용하도록 강화했습니다.
- **호스트 관리 서비스 자체 속성(Own-Property) 조회 강화**: 데스크톱 호스트 관리 서비스의 플러그인 신뢰 승인, 환경설정, 업데이트 캐시 및 런타임 상태 사전 조회를 자체 속성으로 제한해 프로토타입 체인 속성 가림 위험을 차단했습니다.
- **`@extenra/sdk` 정적 검증 및 폴백 파서 고도화**:
  - 다중 분기 값 변환, 바인딩 호출 패턴, 중첩 컨테이너 변경, 대용량 컨테이너 오버플로 추적 및 최신 정규식 플래그까지 정적 싱크 검증 범위를 확장하면서 실제 축소(minified) 플러그인 번들에서의 오탐 0건을 유지했습니다.
  - 정적 평가 중 중첩 그룹 및 반복 선택(alternation)에 대한 선형 시간 정규식 안전성 검증을 강화했습니다.
  - 무의존성 ES2023+ 폴백 파서가 어휘 선언 및 구조 분해·화살표 함수 매개변수 위치의 비바인딩 구문을 표준 ECMAScript 규칙에 맞춰 엄격히 거부하도록 보강했습니다.

## 버그 수정

- **Node.js `>= 24.0.0` CLI Fail-Fast 가드 보강**: Extenra 호스트 CLI와 `@extenra/sdk` CLI 모두 런타임 버전 검증을 통과한 이후에만 하위 모듈을 지연 로드하도록 수정하고, SemVer 메이저 버전 경계 파싱을 엄격화하며 `ERR_UNSUPPORTED_NODE_VERSION` 오류 코드가 `stderr`에 일관되게 출력되도록 보정했습니다.
- **JSDoc 및 `@extenra/sdk` 타입 계약 1:1 정렬**: 코어 정책, 메인 프로세스 서비스, 어댑터, 빌드 스크립트 및 `@extenra/sdk`(`packages/sdk/index.d.ts` 포함) 전반의 `@typedef`, `@param`, `@returns` 문서를 실제 런타임 시그니처와 반환 구조에 1:1로 일치시켰습니다.
- **아카이브 검증 테스트 결정성 확보**: 업데이트 생존성 검증 테스트 픽스처의 비동기 아카이브 스트림 생성을 결정적 동기 생성으로 전환해 병렬 테스트 실행 시 간헐적 불안정성을 제거했습니다.

## 변경된 사항

- **재사용 애드온 릴리즈 워크플로 템플릿**: 재사용 GitHub Actions 애드온 릴리즈 템플릿의 `@extenra/sdk` 버전을 `4.0.1`로 갱신했습니다.
- **문서 동기화**: 영문·한글 시작하기 가이드의 CLI 버전 예시와 릴리즈 노트 아카이브를 `v4.0.1` 기준으로 동기화했습니다.

## 업그레이드 및 검증 정보

- 실행 환경이 **Node.js `>= 24.0.0`**인지 확인한 뒤 기존 데스크톱 설치 환경을 업그레이드하세요:

```bash
node -v
node ./bin/addon-host.js --upgrade
```

- 업그레이드 후 데스크톱 호스트 앱을 1회 재시작하고 원격 웹(Remote Web) 번들을 다시 빌드하세요:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v4.0.0...v4.0.1
