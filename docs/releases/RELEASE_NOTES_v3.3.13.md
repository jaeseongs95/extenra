# Extenra v3.3.13 (2026-11-30)

This security hardening release strengthens isolation across the Desktop Addon Manager, Remote Web runtime, MV3 browser extension storage, network request policies, and `@extenra/sdk` CLI tooling. All users on versions prior to `v3.3.13` are strongly advised to upgrade.

## Highlights
- Strengthened UI isolation and credential handling across the Desktop Addon Manager and Remote Host Bridge.
- Tightened Remote Web runtime isolation, browser extension storage boundaries, and external redirect handling.
- Hardened `@extenra/sdk` package validation, workflow templates, and host-managed network permissions.

## Upgrading & Breaking Changes
- **Desktop**: Run `extenra --upgrade` and restart the desktop application to activate the hardened runtime.
- **Remote Web / MV3 Extension**: Rebuild your Remote Web bundle (`extenra --profile remote-web --build-remote`) and reload the MV3 extension so updated extension storage permissions take effect.
- **Modular Userscripts (`@require`)**: Update pinned `antigravity-remote-host.lib.js` URLs and SHA-256 checksums to `v3.3.13`.

## What's Changed

### Security
- Hardened the Desktop Addon Manager UI so administrative controls remain strictly isolated from peer plugins, require genuine user interaction, and keep pairing credentials confined to the Main Process.
- Strengthened Remote Web runtime boundaries by encapsulating runtime handles, enforcing least-privilege defaults for dynamically registered addons, and isolating privileged userscript APIs from addon execution scopes.
- Migrated MV3 browser extension connection and allowlist persistence to isolated extension storage rather than page-shared browser storage, with fail-closed ephemeral fallback when isolated storage is unavailable.
- Hardened standalone Remote Web network requests with per-hop redirect policy validation and automatic removal of sensitive headers across cross-origin redirects.
- Separated dynamic network permission approvals into host-owned preferences so plugins cannot self-approve additional network targets.
- Tightened `@extenra/sdk` CLI file path containment and upgraded static script safety checks to AST-based validation.
- Hardened reusable workflow templates and CI definitions with explicit minimal permissions, safe parameter handling, and pinned release references.
- Reserved internal host event namespaces exclusively for the host runtime and strengthened local LAN distribution token verification.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Remote Host Library Asset (`v3.3.13`)**: `antigravity-remote-host.lib.js` (`sha256: c7a9ed4d2281a47eb76950fed2882cc3e774359418b110309e0d2cd1d7fce382`)
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.12...v3.3.13

---

# Extenra v3.3.13 (2026-11-30)

이번 보안 강화 릴리즈는 데스크톱 애드온 관리 화면, 원격 웹 런타임, MV3 브라우저 확장 저장소, 네트워크 요청 정책 및 `@extenra/sdk` CLI 전반의 격리와 검증 수준을 강화합니다. `v3.3.13` 미만 버전을 사용 중인 모든 사용자에게 업그레이드를 권장합니다.

## 핵심 변경사항
- 데스크톱 애드온 관리 화면과 Remote Host Bridge 전반의 UI 격리 및 자격증명 보호를 강화했습니다.
- 원격 웹 런타임 경계, 브라우저 확장 전용 저장소 격리 및 외부 리다이렉트 검증을 강화했습니다.
- `@extenra/sdk` 패키지 경로·정적 안전성 검증, 워크플로 템플릿 및 호스트 소유 네트워크 권한 관리를 보강했습니다.

## 업그레이드 안내 및 호환성 변경
- **데스크톱**: `extenra --upgrade`를 실행한 뒤 데스크톱 앱을 재시작하여 강화된 런타임을 적용하세요.
- **원격 웹 / MV3 확장**: 원격 웹 번들을 다시 빌드(`extenra --profile remote-web --build-remote`)하고, 확장 저장소 권한이 반영되도록 MV3 확장을 다시 로드하세요.
- **모듈형 유저스크립트 (`@require`)**: `antigravity-remote-host.lib.js`를 고정 참조하는 경우 URL과 SHA-256 체크섬을 `v3.3.13`으로 갱신하세요.

## 상세 변경 내역

### 보안 강화
- 데스크톱 애드온 관리 화면의 관리자 조작이 다른 플러그인으로부터 격리되고 실제 사용자 입력으로만 동작하도록 강화했으며, 페어링 자격증명이 메인 프로세스 외부로 노출되지 않도록 보호했습니다.
- 원격 웹 런타임 제어 핸들을 내부 캡슐화하고, 동적 등록 애드온에 최소 권한 기본값을 강제하며, 특권 유저스크립트 API가 애드온 실행 스코프에 노출되지 않도록 격리를 강화했습니다.
- MV3 브라우저 확장의 브리지 연결 정보 및 허용 목록 저장을 페이지 공유 저장소가 아닌 격리된 확장 전용 저장소로 전환했으며, 미지원 환경에서는 안전한 임시 메모리로 동작하도록 제한했습니다.
- 독립형 원격 웹 네트워크 요청에서 리다이렉트 단계마다 목적지 정책을 재검증하고, 교차 출처 이동 시 민감 헤더를 자동으로 제거하도록 강화했습니다.
- 동적 네트워크 허용 설정을 호스트 소유 설정으로 분리하여 플러그인이 스스로 네트워크 대상을 확장할 수 없도록 통제했습니다.
- `@extenra/sdk` CLI의 파일 경로 격리 검증을 강화하고, 정적 스크립트 안전성 검사를 구문 트리(AST) 기반 검증으로 고도화했습니다.
- 재사용 가능한 워크플로 템플릿과 CI 설정에 최소 권한 원칙, 안전한 입력 전달 및 버전·커밋 고정 정책을 적용했습니다.
- 내부 호스트 이벤트 네임스페이스를 호스트 런타임 전용으로 예약하고, 로컬 LAN 배포 서버의 토큰 검증 강도를 높였습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `20` 이상 · Antigravity Desktop 및 Remote Web
- **원격 호스트 라이브러리 에셋 (`v3.3.13`)**: `antigravity-remote-host.lib.js` (`sha256: c7a9ed4d2281a47eb76950fed2882cc3e774359418b110309e0d2cd1d7fce382`)
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v3.3.12...v3.3.13
