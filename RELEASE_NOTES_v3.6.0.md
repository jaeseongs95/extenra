# Extenra v3.6.0 (2026-12-01)

This release introduces one-click in-screen trust approval and revocation inside the Desktop Addons Settings UI with live activation, plus zero-dependency installation of any Extenra-compatible plugin directly from a GitHub repository URL.

## Highlights
- Added in-screen **Approve Trust** (`신뢰 승인`) with explicit SHA-256 verification and **Revoke** (`승인 해제`) controls directly in the Desktop Addons Settings list, activating or disposing plugins immediately across open windows without restarting.
- Added automatic plugin installation from a GitHub repository URL (`https://github.com/<owner>/<repo>` or `owner/repo[@ref]`) both inside the Desktop Settings UI and via CLI (`extenra --install-github <url> [--ref <ref>]`).
- Preserved Extenra's strict default-deny trust boundary for remote installations: remote build scripts are never executed, archives and manifests are validated in isolation, and `trusted` plugins always require explicit user confirmation of their live SHA-256 digest before activation.

## What's Changed

### Security
- Enforced strict GitHub HTTPS host allowlists, redirect hop limits, and safe archive extraction preventing symbolic/hard links, traversal, unsafe paths, and archive bombs while preserving existing plugin `data/` directories on upgrade.
- Pinned in-UI trust confirmations against live SHA-256 digests (`expectedRendererSha256`) and checked active-window IPC bindings on approval, revocation, and installation channels.

### Added
- **In-UI Trust Management**: Added live SHA-256 review, approval confirmation, revocation, and instant live Main/Renderer reconciliation in the Host Settings UI.
- **GitHub Repository Installer (UI & CLI)**: Added zero-dependency GitHub release/branch archive installation with automatic manifest discovery (`addon-manifest.v3.json`, `addon-manifest.json`, `v2`, `v1`), release asset fallback for prebuilt renderer bundles, slot-conflict detection, and CLI `--install-github <url> [--ref <ref>]`.
- **Installer CLI Docs**: Documented `--install-github` in `docs/cli-reference.md` and `docs/cli-reference.ko.md`.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Upgrading**: Run `addon-host --upgrade` on Desktop (and reload the Desktop window to load the updated Settings UI) and rebuild Remote Web bundles with `addon-host --build-remote`.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.5.0...v3.6.0

---

# Extenra v3.6.0 (2026-12-01)

이번 릴리즈는 데스크톱 애드온 설정 화면에서 바로 신뢰 승인과 해제를 수행해 재시작 없이 즉시 활성화할 수 있는 인스크린 신뢰 관리 기능과, GitHub 저장소 주소만으로 Extenra 호환 플러그인을 자동 설치하는 무의존 GitHub 설치 기능을 도입합니다.

## 핵심 변경사항
- 데스크톱 네이티브 호스트 애드온 목록 화면에 **신뢰 승인** 및 **승인 해제** 버튼과 SHA-256 해시 확인 패널을 추가해 앱 재시작 없이 열려 있는 창에 즉시 반영되도록 했습니다.
- 데스크톱 설정 화면 및 CLI(`extenra --install-github <url> [--ref <ref>]`)에 GitHub 저장소 주소(`https://github.com/<owner>/<repo>` 또는 `owner/repo[@ref]`) 입력만으로 Extenra 호환 플러그인을 자동 검증·설치하는 기능을 추가했습니다.
- 원격 빌드 스크립트 비실행, 격리 검증, `trusted` 플러그인 기본 거부(명시적 SHA-256 사용자 승인 필수) 등 기존 기본 거부 신뢰 경계를 그대로 유지했습니다.

## 상세 변경 내역

### 보안 강화
- GitHub HTTPS 허용 도메인 및 리다이렉트 제한을 강제하고, 심볼릭·하드 링크, 경로 탈출 및 과대 아카이브를 차단하는 안전한 압축 해제와 업그레이드 시 기존 `data/` 디렉터리 보존을 적용했습니다.
- UI 신뢰 승인 확정 시 화면에 표시된 SHA-256 해시 일치 검증(`expectedRendererSha256`)과 모든 신규 관리 IPC 채널의 활성 창 바인딩 검증을 강제했습니다.

### 신규 기능
- **화면 내 신뢰 승인·해제**: 호스트 설정 화면에서 플러그인별 번들 SHA-256 확인 후 즉시 승인·해제하고 메인 훅 및 모든 활성 창을 실시간 재동기화합니다.
- **GitHub 저장소 자동 설치(UI 및 CLI)**: `addon-manifest*.json` 자동 탐색, 릴리즈 에셋 사전 빌드 번들 폴백, 슬롯 충돌 검사 및 `extenra --install-github <url> [--ref <ref>]` CLI 명령을 추가했습니다.
- **CLI 레퍼런스 문서**: 영문·한글 CLI 레퍼런스에 `--install-github` 명령을 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **업그레이드 안내**: 데스크톱에서는 `addon-host --upgrade` 실행 후 창을 새로고침하여 최신 설정 UI를 반영하고, 원격 웹 번들은 `addon-host --build-remote`로 갱신하세요.
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.5.0...v3.6.0
