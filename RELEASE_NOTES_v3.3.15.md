# Extenra v3.3.15 (2026-12-01)

This release delivers comprehensive defense-in-depth hardening across the Desktop Settings Admin UI, Remote Web bridge delegation, plugin event bus, and `@extenra/sdk` static analyzer, alongside standardized bilingual documentation and historical release notes. Upgrading from earlier `v3.3.x` releases is strongly recommended.

## Highlights
- Strengthened Desktop Settings UI and plugin event bus isolation against runtime JavaScript and DOM prototype tampering.
- Tightened Remote Web capability gating so dynamically registered `restricted` addons cannot delegate privileged network or secret-header requests to the Desktop Remote Host Bridge.
- Expanded `@extenra/sdk` static sink analysis to cover additional obfuscated syntax forms and unsafe DOM/worker creation patterns.
- Standardized historical release notes across all published versions with bilingual English/Korean parity and Keep a Changelog formatting.

## What's Changed

### Security
- Hardened Desktop Settings UI DOM construction and native user-interaction verification using pre-captured, bound host primitives across both prototype-getter and own-property browser event models. Users on versions prior to `v3.3.15` are advised to upgrade.
- Enforced strict secrets-capability checks prior to Remote Web outbound network delegation and prevented dynamically registered external browser addons from delegating requests through the paired Desktop Remote Host Bridge.
- Hardened reserved `host:*` event-bus topic isolation using pre-captured collection and string primitives.
- Expanded `@extenra/sdk` AST and zero-dependency fallback static scanning to detect Unicode-escaped identifiers, parenthesized/sequence/template expressions, dynamic code aliases, tagged templates, and unsafe DOM element, attribute, parser, and worker sinks.

### Changed
- Standardized historical release notes (`v1.0.0` through `v3.3.6`) to consistent Keep a Changelog 1.1.0 bilingual EN/KO formatting with ISO 8601 release dates and comparison links.
- Added automated cross-platform regression tests covering Windows directory-junction containment, prototype-tampering resilience, Remote Web capability boundaries, and SDK static analysis.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Upgrading**: Run `addon-host --upgrade` on Desktop (no host bundle re-patch required) and refresh Remote Web bundles with `addon-host --build-remote`.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.14...v3.3.15

---

# Extenra v3.3.15 (2026-12-01)

이번 릴리즈는 데스크톱 설정 관리 UI, 원격 웹 브리지 위임, 플러그인 이벤트 버스 및 `@extenra/sdk` 정적 분석기 전반의 심층 방어를 강화하고, 모든 과거 릴리즈 노트를 영문·한국어 표준 포맷으로 정비했습니다. 기존 `v3.3.x` 사용자는 업그레이드를 권장합니다.

## 핵심 변경사항
- 런타임 JavaScript 및 DOM 프로토타입 변조에 대비해 데스크톱 설정 UI와 플러그인 이벤트 버스의 격리를 강화했습니다.
- 원격 웹에서 동적으로 등록된 `restricted` 애드온이 페어링된 데스크톱 원격 호스트 브리지로 특권 네트워크·시크릿 헤더 요청을 위임하지 못하도록 역량 검사를 강화했습니다.
- `@extenra/sdk` 정적 싱크 분석기의 난독화 구문 및 위험 DOM·워커 생성 패턴 탐지 범위를 확대했습니다.
- 전체 발행 버전의 과거 릴리즈 노트를 영문·한국어 1:1 동등 및 Keep a Changelog 표준 포맷으로 정비했습니다.

## 상세 변경 내역

### 보안 강화
- 데스크톱 설정 UI의 DOM 생성 및 네이티브 사용자 입력 검증 전반을 사전 캡처·바인딩된 호스트 기본 함수 기반으로 전환하고, 프로토타입 게터 및 자체 속성 이벤트 모델을 모두 안전하게 검증하도록 강화했습니다. `v3.3.15` 미만 버전을 사용 중이라면 업그레이드를 권장합니다.
- 원격 웹 송신 네트워크 위임 전에 시크릿 역량 보유 여부를 엄격히 선검증하고, 동적 등록된 외부 브라우저 애드온의 데스크톱 원격 호스트 브리지 위임을 차단했습니다.
- 예약된 `host:*` 이벤트 버스 토픽 보호에 사전 캡처된 컬렉션 및 문자열 기본 함수를 적용했습니다.
- `@extenra/sdk` AST 및 무의존성 폴백 정적 검사기를 확장하여 유니코드 이스케이프 식별자, 괄호·시퀀스·템플릿 표현식, 동적 코드 별칭, 태그드 템플릿 및 안전하지 않은 DOM 요소·속성·파서·워커 싱크를 모두 탐지하도록 강화했습니다.

### 개선 및 변경
- 과거 릴리즈 노트(`v1.0.0`~`v3.3.6`)를 ISO 8601 날짜, Keep a Changelog 1.1.0 구조, 영문·한국어 1:1 동등 본문 및 버전 비교 링크 형식으로 표준화했습니다.
- Windows 디렉터리 정션 경계 검증, 프로토타입 변조 내성, 원격 웹 역량 격리 및 SDK 정적 분석에 대한 크로스 플랫폼 자동 회귀 테스트를 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **업그레이드 안내**: 데스크톱에서는 `addon-host --upgrade`(호스트 번들 재패치 불필요)를 실행하고, 원격 웹 번들은 `addon-host --build-remote`로 갱신하세요.
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.3.14...v3.3.15
