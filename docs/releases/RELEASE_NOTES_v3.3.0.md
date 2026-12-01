# Extenra v3.3.0 (2026-11-26)

Introduces the OS-encrypted `ctx.secrets` vault API and host-side `secretHeaders` injection for `ctx.net.fetch`, keeping API keys out of renderer memory by default.

## Highlights
- Added per-plugin `ctx.secrets` storage encrypted at rest on Desktop via Electron `safeStorage` (DPAPI / Keychain / Secret Service) for trusted plugins.
- Added host-side `secretHeaders` injection in `ctx.net.fetch` so outbound requests include credentials without exposing plaintext secrets to the renderer.
- Supported seamless `ctx.secrets` and `secretHeaders` delegation over the paired Remote Host Bridge.

## What's Changed

### Security
- Encrypted per-plugin secrets at rest using OS-native keystores and kept plaintext values out of renderer memory unless explicitly permitted (`allowRead: true`).
- Automatically stripped authorization, API-key, and injected secret headers on cross-host HTTP redirects.

### Added
- Added `permissions.secrets` in `AddonManifest.v3`, `ctx.secrets` (`set`, `has`, `delete`, `keys`, `getPersistenceMode`), and `ctx.net.fetch(..., { secretHeaders })`.
- Added `/v1/secrets/*` routes on the Remote Host Bridge and matching `@extenra/sdk` test-host helpers.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.2.1...v3.3.0

---

# Extenra v3.3.0 (2026-11-26)

OS 암호화 기반 `ctx.secrets` 금고 API와 호스트 측 `ctx.net.fetch` `secretHeaders` 주입 기능을 도입하여 기본적으로 API 키가 렌더러 메모리에 노출되지 않도록 했습니다.

## 핵심 변경사항
- 신뢰 플러그인을 위해 데스크톱에서 Electron `safeStorage`(DPAPI / Keychain / Secret Service)로 암호화 저장하는 플러그인별 `ctx.secrets` 금고를 추가했습니다.
- 평문 시크릿을 렌더러에 노출하지 않고 메인 프로세스에서 송신 헤더에 자동 주입하는 `ctx.net.fetch` `secretHeaders` 기능을 추가했습니다.
- 페어링된 원격 호스트 브리지를 통한 `ctx.secrets` 및 `secretHeaders` 연동을 지원합니다.

## 상세 변경 내역

### 보안 강화
- OS 네이티브 키스토어로 플러그인별 시크릿을 암호화 저장하고 명시적 허용(`allowRead: true`) 없이는 평문 값을 렌더러에 노출하지 않도록 설계했습니다.
- 교차 호스트 HTTP 리다이렉트 시 인증·API 키 및 주입된 시크릿 헤더를 자동으로 제거합니다.

### 신규 기능
- `AddonManifest.v3`의 `permissions.secrets`, `ctx.secrets`(`set`, `has`, `delete`, `keys`, `getPersistenceMode`) 및 `ctx.net.fetch(..., { secretHeaders })`를 추가했습니다.
- 원격 호스트 브리지의 `/v1/secrets/*` 경로와 `@extenra/sdk` 테스트 호스트 도우미를 추가했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.2.1...v3.3.0
