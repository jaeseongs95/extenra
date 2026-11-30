# Extenra v3.1.1 (2026-11-26)

Adds Chrome/Edge Private Network Access (PNA) preflight header support on the Remote Host Bridge and adds self-hosted HTTPS deployment examples.

## Highlights
- Added `Access-Control-Allow-Private-Network: true` preflight handling so Chromium browsers on the same PC can reach the local Remote Host Bridge cleanly.
- Added copy-pasteable self-hosted HTTPS guides for reverse proxies, Cloudflare Tunnel, and Tailscale Funnel.

## What's Changed

### Changed
- Expanded Remote Web documentation with self-hosted HTTPS termination examples.

### Fixed
- Fixed Chromium Private Network Access preflight rejections when connecting from `https://antigravity.google.com` to a same-PC `127.0.0.1` bridge.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.1.0...v3.1.1

---

# Extenra v3.1.1 (2026-11-26)

원격 호스트 브리지에 Chrome/Edge Private Network Access(PNA) 프리플라이트 헤더 지원을 추가하고 셀프 호스팅 HTTPS 연결 문서를 보강했습니다.

## 핵심 변경사항
- 같은 PC의 Chromium 브라우저가 로컬 원격 호스트 브리지에 원활히 연결할 수 있도록 `Access-Control-Allow-Private-Network: true` 프리플라이트 응답을 추가했습니다.
- 리버스 프록시, Cloudflare Tunnel, Tailscale Funnel을 이용한 셀프 호스팅 HTTPS 연결 예시를 문서에 추가했습니다.

## 상세 변경 내역

### 개선 및 변경
- 원격 웹 문서에 셀프 호스팅 HTTPS 종단 구성 예시를 보강했습니다.

### 버그 수정
- `https://antigravity.google.com`에서 동일 PC의 `127.0.0.1` 브리지로 연결할 때 Chromium PNA 프리플라이트가 차단되던 문제를 수정했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.1.0...v3.1.1
