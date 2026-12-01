# Extenra v3.3.14 (2026-11-30)

This security hardening release further strengthens early runtime isolation across the Desktop Addon Manager, Remote Web runtime, and `@extenra/sdk` packaging checks while preserving seamless multi-addon coexistence. All users on versions prior to `v3.3.14` are advised to upgrade.

## Highlights
- Strengthened early runtime isolation across the Desktop Addon Manager and internal event bus against unexpected environment modifications.
- Tightened Remote Web bootstrap sealing, userscript API isolation, and default Remote Host Drawer isolation while maintaining unified multi-addon coexistence.
- Expanded `@extenra/sdk` CLI packaging path validation and static script safety analysis.

## Upgrading & Breaking Changes
- **Desktop**: Run `extenra --upgrade` and restart the desktop application to apply the hardened runtime.
- **Remote Web / MV3 Extension**: Rebuild your Remote Web bundle (`extenra --profile remote-web --build-remote`) and reload the MV3 extension.
- **Modular Userscripts (`@require`)**: Update pinned `antigravity-remote-host.lib.js` URLs and SHA-256 checksums to `v3.3.14`.

## What's Changed

### Security
- Strengthened early runtime initialization in the Desktop Addon Manager and host event bus so administrative interactions and reserved host event namespaces remain consistently isolated from peer plugin modifications. Users on versions prior to `v3.3.14` are advised to upgrade.
- Hardened the public Remote Web bootstrap interface with single-execution sealing, stricter duplicate-boot protection, and non-configurable privileged API isolation.
- Switched the default Remote Host Drawer container to stricter isolation across userscript and browser extension builds while supporting unified multi-addon coexistence through slotted rendering.
- Hardened `@extenra/sdk` packaging path verification against unresolved symbolic links and expanded static script safety checks across both AST and zero-dependency fallback analysis.

### Changed
- Updated reusable `@extenra/sdk` release workflow template pin to `@extenra/sdk@3.3.14`.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Remote Host Library Asset (`v3.3.14`)**: `antigravity-remote-host.lib.js` (`sha256: 7853532100d813d799e539cdaecfa5c0a8b549afa5b90ce887a996d255da77c6`)
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.13...v3.3.14

---

# Extenra v3.3.14 (2026-11-30)

이번 보안 강화 릴리즈는 데스크톱 애드온 관리 화면, 원격 웹 런타임 및 `@extenra/sdk` 패키징 검증 전반의 초기 실행 격리를 한층 강화하면서도 다중 애드온 공존 경험을 그대로 유지합니다. `v3.3.14` 미만 버전을 사용 중인 모든 사용자에게 업그레이드를 권장합니다.

## 핵심 변경사항
- 예기치 않은 환경 변경에도 데스크톱 애드온 관리 화면과 내부 이벤트 버스의 격리가 일관되게 유지되도록 초기 실행 보호를 강화했습니다.
- 원격 웹 부트스트랩 봉인, 유저스크립트 API 격리 및 원격 호스트 드로어의 기본 격리 수준을 높이면서도 통합 다중 애드온 공존을 유지했습니다.
- `@extenra/sdk` CLI의 패키징 경로 안전성 검사와 정적 스크립트 분석 범위를 확대했습니다.

## 업그레이드 안내 및 호환성 변경
- **데스크톱**: `extenra --upgrade`를 실행한 뒤 데스크톱 앱을 재시작하여 강화된 런타임을 적용하세요.
- **원격 웹 / MV3 확장**: 원격 웹 번들을 다시 빌드(`extenra --profile remote-web --build-remote`)하고 MV3 확장을 다시 로드하세요.
- **모듈형 유저스크립트 (`@require`)**: `antigravity-remote-host.lib.js`를 고정 참조하는 경우 URL과 SHA-256 체크섬을 `v3.3.14`로 갱신하세요.

## 상세 변경 내역

### 보안 강화
- 데스크톱 애드온 관리 화면과 호스트 이벤트 버스의 초기 실행 보호를 강화하여 다른 플러그인의 환경 변경이 발생하더라도 관리자 조작과 예약된 호스트 이벤트 네임스페이스가 일관되게 격리되도록 개선했습니다. `v3.3.14` 미만 버전을 사용 중인 경우 업그레이드를 권장합니다.
- 공개 원격 웹 부트스트랩 인터페이스를 단일 실행으로 봉인하고 중복 부트 차단 및 특권 API 격리 수준을 강화했습니다.
- 유저스크립트 및 브라우저 확장 빌드 전반에서 원격 호스트 드로어 컨테이너의 기본 격리 모드를 강화했으며, 슬롯 기반 투영으로 다중 애드온 통합 공존을 계속 지원합니다.
- `@extenra/sdk` 패키징 경로 검사에서 미해결 심볼릭 링크 차단을 보강하고, AST 및 무의존성 폴백 정적 스크립트 안전성 분석 범위를 확대했습니다.

### 개선 및 변경
- 재사용 가능한 `@extenra/sdk` 릴리즈 워크플로 템플릿의 패키지 버전을 `@extenra/sdk@3.3.14`로 갱신했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `20` 이상 · Antigravity Desktop 및 Remote Web
- **원격 호스트 라이브러리 에셋 (`v3.3.14`)**: `antigravity-remote-host.lib.js` (`sha256: 7853532100d813d799e539cdaecfa5c0a8b549afa5b90ce887a996d255da77c6`)
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v3.3.13...v3.3.14
