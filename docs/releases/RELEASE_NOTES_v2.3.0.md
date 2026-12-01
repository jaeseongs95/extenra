# Extenra v2.3.0 (2026-11-24)

Introduces the Remote Web Host (`antigravity-remote-web`) built on a transport-neutral `HostBridgePort`, bringing desktop renderer addons to web browsers.

## Highlights
- Extracted the transport-neutral `HostBridgePort` so the shared renderer kernel runs identically on Desktop and Remote Web.
- Added multi-profile manifest compatibility (`hostProfiles`, `excludeHostProfiles`) and `--build-remote` bundling.
- Shipped strict origin allowlisting, scoped Trusted Types enforcement, and a Shadow DOM remote addon drawer.

## What's Changed

### Security
- Added fail-closed HTTPS origin allowlisting, scoped Trusted Types guards, and zero-HTML-sink DOM helpers for browser execution.
- Applied default-deny SHA-256 trust checks during remote addon collection and fail-closed `mainHook` capability filtering.

### Added
- Added the `antigravity-remote-web` host profile, Remote Web browser adapter, and deterministic `--build-remote` build pipeline.
- Added Chromium end-to-end verification covering strict CSP, Shadow DOM CSS isolation, and drawer controls.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v2.2.0...v2.3.0

---

# Extenra v2.3.0 (2026-11-24)

전송 중립 `HostBridgePort` 기반의 원격 웹 호스트(`antigravity-remote-web`)를 도입하여 데스크톱 렌더러 애드온을 웹 브라우저에서도 실행할 수 있게 했습니다.

## 핵심 변경사항
- 공용 렌더러 커널이 데스크톱과 원격 웹에서 동일하게 동작하도록 전송 중립 `HostBridgePort`를 추출했습니다.
- 다중 프로필 매니페스트 호환성(`hostProfiles`, `excludeHostProfiles`)과 `--build-remote` 번들링 명령을 추가했습니다.
- 엄격한 출처 허용 목록, 스코프 Trusted Types 강제 및 Shadow DOM 원격 애드온 드로어를 제공합니다.

## 상세 변경 내역

### 보안 강화
- 브라우저 실행을 위한 fail-closed HTTPS 출처 허용 목록, 스코프 Trusted Types 가드 및 HTML 싱크 없는 DOM 도우미를 추가했습니다.
- 원격 애드온 수집 단계에 기본 거부 SHA-256 신뢰 검증과 `mainHook` fail-closed 필터링을 적용했습니다.

### 신규 기능
- `antigravity-remote-web` 호스트 프로필, 원격 웹 브라우저 어댑터 및 결정적 `--build-remote` 빌드 파이프라인을 추가했습니다.
- 엄격한 CSP, Shadow DOM CSS 격리 및 드로어 제어를 검증하는 Chromium E2E 테스트를 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v2.2.0...v2.3.0
