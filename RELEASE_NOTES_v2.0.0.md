# Extenra v2.0.0 (2026-11-23)

Major release introducing the zero-dependency content-addressed staged runtime, Isolated World 998 execution, Shadow DOM slot isolation, AddonManifest.v2, and default-deny SHA-256 trust pinning.

## Highlights
- Replaced monolithic loader generation with a thin shim delegating to an immutable, zero-dependency staged runtime (`runtime/<buildSha8>/`).
- Moved desktop renderer execution to Isolated World `998` with a sandboxed preload bridge and zero Page World `0` exposure.
- Introduced `AddonManifest.v2`, Shadow DOM slot and CSS isolation, and default-deny SHA-256 `trust-policy.json` approvals (`trust approve|revoke|list`).

## Upgrading & Breaking Changes
- Privileged addons (`trustLevel: "trusted"`, `mainHook`, or `document-transform`) now require explicit SHA-256 approval via `addon-host trust approve <pluginId>` before execution.
- Existing `AddonManifest.v1` plugins remain supported through the backward-compatibility normalizer.

## What's Changed

### Security
- Added default-deny SHA-256 trust verification for privileged renderer scripts and main-process hooks, plus single-claim frame/origin/nonce IPC verification.
- Enforced Shadow DOM slot isolation and scoped CSS validation for `AddonManifest.v2` plugins.
- Hardened backup retention confinement, safe JSON parsing, and host-token authentication across renderer kernel management calls.

### Added
- Added deterministic zero-dependency runtime staging (`--upgrade` without re-patching host bundles), `trust approve|revoke|list` CLI commands, and backup pruning (`N=3`).
- Added a LIFO modal/popover portal arbiter coordinating Escape handling and focus restoration with native host dialogs.

### Changed
- Upgraded `--status` and `--doctor` diagnostics to report staged runtime `buildSha8` and trust policy health.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v1.0.1...v2.0.0

---

# Extenra v2.0.0 (2026-11-23)

무의존성 콘텐츠 주소 기반 스테이징 런타임, Isolated World 998 실행, Shadow DOM 슬롯 격리, AddonManifest.v2 및 기본 거부 SHA-256 신뢰 피닝을 도입한 메이저 릴리즈입니다.

## 핵심 변경사항
- 단일 대형 로더 대신 불변·무의존성 스테이징 런타임(`runtime/<buildSha8>/`)으로 위임하는 경량 심 구조로 전환했습니다.
- 데스크톱 렌더러 실행을 Page World `0` 노출 없는 샌드박스 프리로드와 Isolated World `998`로 이전했습니다.
- `AddonManifest.v2`, Shadow DOM 슬롯·CSS 격리 및 기본 거부 SHA-256 `trust-policy.json` 승인 명령(`trust approve|revoke|list`)을 도입했습니다.

## 업그레이드 안내 및 호환성 변경
- 특권 애드온(`trustLevel: "trusted"`, `mainHook`, `document-transform`)은 실행 전 `addon-host trust approve <pluginId>`를 통한 명시적 SHA-256 승인이 필요합니다.
- 기존 `AddonManifest.v1` 플러그인은 하위 호환 정규화기를 통해 계속 지원됩니다.

## 상세 변경 내역

### 보안 강화
- 특권 렌더러 스크립트 및 메인 프로세스 훅에 기본 거부 SHA-256 신뢰 검증과 단일 사용 프레임·출처·논스 IPC 검증을 도입했습니다.
- `AddonManifest.v2` 플러그인에 Shadow DOM 슬롯 격리 및 스코프 CSS 검증을 강제했습니다.
- 백업 보관 경로 격리, 안전한 JSON 파싱 및 렌더러 커널 관리 호출의 호스트 토큰 인증을 강화했습니다.

### 신규 기능
- 결정적 무의존성 런타임 스테이징(호스트 번들 재패치 없는 `--upgrade`), `trust approve|revoke|list` CLI 명령 및 백업 보관 정리(`N=3`)를 추가했습니다.
- 네이티브 다이얼로그와 Escape·포커스 복원을 조율하는 LIFO 모달·팝오버 포털 중재기를 추가했습니다.

### 개선 및 변경
- `--status` 및 `--doctor` 진단에 스테이징 런타임 `buildSha8`과 신뢰 정책 상태를 포함하도록 개선했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v1.0.1...v2.0.0
