# Extenra v3.3.7 (2026-11-30)

This release hardens asynchronous runtime isolation in the desktop and remote renderer environments and stabilizes startup reconciliation. Upgrading from earlier `v3.3.x` releases is recommended.

## Highlights
- Strengthened asynchronous lifecycle and error-isolation guarantees across renderer plugin execution.
- Eliminated a startup race condition during initial desktop host reconciliation.
- Expanded automated stability and lifecycle regression coverage.

## What's Changed

### Security
- Hardened asynchronous promise and callback handling across the renderer runtime so plugin lifecycle isolation and cleanup guarantees remain consistent under unexpected global modifications. Users on versions prior to `v3.3.7` are advised to upgrade.

### Fixed
- Fixed an issue where initial desktop startup could trigger redundant reconciliation when explicit reconciliation or shutdown occurred concurrently.
- Improved timing stability across cross-platform automated verification suites.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.6...v3.3.7

---

# Extenra v3.3.7 (2026-11-30)

이번 릴리즈는 데스크톱 및 원격 웹 렌더러의 비동기 실행 격리를 강화하고 초기 구동 시 동기화 안정성을 개선합니다. 기존 `v3.3.x` 사용자는 업그레이드를 권장합니다.

## 핵심 변경사항
- 렌더러 플러그인 실행 전반의 비동기 생명주기 및 오류 격리 보장을 강화했습니다.
- 데스크톱 호스트 초기 구동 시 발생할 수 있는 중복 동기화 경합을 해소했습니다.
- 비동기 안정성 및 생명주기 자동 검증 범위를 확대했습니다.

## 상세 변경 내역

### 보안 강화
- 렌더러 런타임의 비동기 실행 및 정리 경로를 강화하여 예기치 않은 전역 환경 변경이 발생하더라도 플러그인 격리와 정리 동작이 일관되게 유지되도록 개선했습니다. `v3.3.7` 미만 버전을 사용 중인 경우 업그레이드를 권장합니다.

### 버그 수정
- 데스크톱 앱 시작 시점과 명시적 동기화 또는 종료가 겹칠 때 불필요한 중복 동기화가 발생하던 문제를 수정했습니다.
- 크로스 플랫폼 자동 테스트 환경의 타이밍 안정성을 개선했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `20` 이상 · Antigravity Desktop 및 Remote Web
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v3.3.6...v3.3.7
