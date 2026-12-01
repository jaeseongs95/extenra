# Extenra v3.3.3 (2026-11-27)

Strengthens cryptographic token generation, linear-time input parsing, deterministic sorting, and async reliability across Desktop and Remote Web.

## Highlights
- Enforced fail-closed cryptographically secure randomness for all runtime token generation.
- Replaced backtracking-prone regular expressions with linear-time parsing across host and remote bundlers.
- Standardized locale-independent deterministic sorting and explicit async error handling.

## What's Changed

### Security
- Enforced fail-closed cryptographic random token generation across Desktop and Remote Web runtimes.
- Eliminated backtracking-prone input parsing patterns to protect against malformed input slowdowns.
- Hardened trusted hook compilation with direct function compilation.

### Changed
- Standardized deterministic code-unit sorting and improved asynchronous promise handling across host modules.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.2...v3.3.3

---

# Extenra v3.3.3 (2026-11-27)

데스크톱과 원격 웹 전반에서 암호학적 토큰 생성, 선형 시간 입력 파싱, 결정적 정렬 및 비동기 안정성을 강화한 패치 릴리즈입니다.

## 핵심 변경사항
- 모든 런타임 토큰 생성에서 암호학적으로 안전한 난수만 허용하도록 fail-closed 정책을 적용했습니다.
- 호스트 및 원격 웹 번들러 전반의 패턴 파싱을 선형 시간 처리로 전환했습니다.
- 로캘 비의존 결정적 정렬과 명시적 비동기 오류 처리를 표준화했습니다.

## 상세 변경 내역

### 보안 강화
- 데스크톱 및 원격 웹 런타임 전반에서 암호학적 난수 생성이 불가할 때 fail-closed로 동작하도록 강화했습니다.
- 비정상 입력으로 인한 처리 지연을 방지하기 위해 역추적 우려가 있는 파싱 패턴을 선형 시간 처리로 교체했습니다.
- 신뢰 훅 컴파일을 직접 함수 컴파일 방식으로 강화했습니다.

### 개선 및 변경
- 호스트 모듈 전반에 결정적 코드 단위 정렬을 적용하고 비동기 프로미스 오류 처리를 개선했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.3.2...v3.3.3
