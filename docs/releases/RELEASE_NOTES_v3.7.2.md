# Extenra v3.7.2 (2026-12-01)

Security hardening release strengthening plugin self-update authorization, trusted installation & approval boundaries, release checksum verification, file export safeguards, CI workflow hygiene, and `@extenra/sdk` static safety checks.

## Highlights

- **Strict Plugin Self-Update Policy & Consent**: Plugin-initiated updates require an active user gesture on Desktop, enforce per-plugin concurrency & rate-limit guards, respect host auto-update policies, and block unattended manifest permission expansions.
- **Main-Process Trust Approval Transparency**: The Desktop Addon Manager displays the live Main-Process hook bundle digest alongside the renderer digest and verifies both digests atomically during approval.
- **Fail-Closed Checksum & Install Integrity**: Release installations require matching `SHA256SUMS.txt` entries whenever published checksums are present, record truthful verification tiers, and prevent cross-repository overwrites or silent downgrades of existing plugins.
- **Hardened File Exports, Workflows & SDK Checks**: Enforced strict filename/MIME allowlists and user-gesture checks on `ctx.files.exportText()`, hardened CI/release workflows, and expanded `@extenra/sdk` static check coverage.

## Security

- **Plugin Self-Update Safeguards**: Enforced active user-gesture verification on Desktop `ctx.updates.requestUpdate()`, per-plugin update locking and cooldown throttling, strict host auto-update policy checks, and automatic blocking of manifest permission expansions during unattended updates so users must explicitly review expanded capabilities.
- **Repository & Installation Binding Integrity**: Strengthened GitHub addon installation checks to prevent accidental overwrites of already-installed plugins, enforce repository source binding consistency, and uphold anti-downgrade guarantees.
- **Atomic Main-Process Code Trust Approval**: Surfaced live Main-Process hook bundle digests and clear host-privilege warnings in the Desktop trust approval flow, and enforced expected-digest matching for both renderer and Main-Process bundles upon approval.
- **Strict Release Checksum Membership & Verification Tiers**: Required selected release assets and fallback tarballs to be listed in `SHA256SUMS.txt` whenever a checksum manifest is published, and ensured recorded verification tiers accurately reflect cryptographic signatures, checksums, or digests.
- **File Export Allowlist & Gesture Enforcement**: Restricted `ctx.files.exportText()` to an allowlist of safe text/data file extensions and MIME types, rejected reserved filenames, and required an active user gesture before triggering downloads.
- **Symlink-Safe Host Metadata I/O**: Hardened Desktop host administration metadata reads and writes to inspect entries without following symbolic links or NTFS junctions.
- **CI Workflow & SDK Static Check Hardening**: Added `persist-credentials: false` and explicit least-privilege permissions across workflows, updated the reusable addon release workflow template to `@extenra/sdk@3.7.2` with argument boundary guards, and broadened `@extenra/sdk` static safety checks and CLI option-separator handling.

## Changed

- **Expanded Cross-Platform Verification**: Added comprehensive regression and boundary test suites across update management, trust approval IPC, Desktop settings UI, browser file I/O, and `@extenra/sdk`, while strengthening Windows file-system safety test assertions.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.7.1...v3.7.2

---

# Extenra v3.7.2 (한국어)

배포일: 2026-12-01

플러그인 자체 업데이트 승인 정책, 신뢰 설치 및 승인 경계, 릴리즈 체크섬 검증, 파일 내보내기 보호, CI 워크플로 위생, 그리고 `@extenra/sdk` 정적 안전 검사를 전반적으로 강화한 보안 릴리즈입니다.

## 핵심 변경사항

- **플러그인 자체 업데이트 동의 및 정책 강화**: 데스크톱에서 플러그인이 요청하는 업데이트에 활성 사용자 제스처 검증, 플러그인별 독립 잠금·쿨다운 제한, 호스트 자동 업데이트 정책 준수 및 무인 권한 확장 차단을 적용했습니다.
- **메인 프로세스 신뢰 승인 투명성 강화**: 데스크톱 애드온 관리 화면에 렌더러 번들과 함께 메인 프로세스 훅 번들의 실시간 SHA-256 해시와 권한 안내를 표시하고, 승인 시 두 해시를 모두 원자적으로 대조합니다.
- **실패 차단(Fail-Closed) 체크섬·설치 무결성**: 릴리즈에 `SHA256SUMS.txt`가 제공되는 경우 모든 다운로드 대상의 체크섬 등재를 필수로 검증하고, 실제 검증 단계를 정확히 기록하며, 기존 플러그인 덮어쓰기·저장소 충돌·임의 다운그레이드를 차단합니다.
- **파일 내보내기·워크플로·SDK 검사 강화**: `ctx.files.exportText()`에 안전한 확장자·MIME 허용 목록과 사용자 제스처 요구를 도입하고, CI·릴리즈 템플릿과 `@extenra/sdk` 정적 안전 검사를 강화했습니다.

## 보안 강화

- **플러그인 자체 업데이트 보호**: 데스크톱 `ctx.updates.requestUpdate()`에 활성 사용자 제스처 확인, 플러그인별 독립 실행 잠금 및 요청 쿨다운 제한, 호스트 자동 업데이트 정책 강제를 적용했으며, 무인 업데이트 중 매니페스트 권한이 확장되는 경우 자동 적용을 차단해 사용자 검토를 거치도록 했습니다.
- **설치 대상 및 저장소 바인딩 무결성**: GitHub 애드온 설치 시 이미 설치된 플러그인 식별자 충돌, 기존 저장소 바인딩 불일치, 버전 다운그레이드를 사전 차단하도록 검증을 강화했습니다.
- **메인 프로세스 코드 원자적 신뢰 승인**: 메인 프로세스 훅을 선언한 플러그인의 실시간 번들 해시와 권한 경고를 신뢰 승인 UI에 노출하고, 승인 요청 시 렌더러·메인 훅 기대 해시가 실시간 번들과 모두 일치할 때만 승인되도록 강화했습니다.
- **릴리즈 체크섬 등재 필수화 및 검증 등급 정확화**: `SHA256SUMS.txt`가 포함된 릴리즈에서는 선택된 아카이브와 폴백 타르볼 모두 체크섬 목록 등재를 필수로 검증하고, 서명·체크섬·다이제스트 여부에 따라 검증 등급을 정확히 기록하도록 정비했습니다.
- **파일 내보내기 허용 목록 및 제스처 검증**: `ctx.files.exportText()`에서 안전한 텍스트·데이터 계열 확장자와 MIME 타입만 허용하고, 예약된 파일명을 차단하며, 활성 사용자 제스처가 있을 때만 다운로드를 수행하도록 강화했습니다.
- **심볼릭 링크 비추적 호스트 메타데이터 I/O**: 데스크톱 호스트 관리 서비스의 설정·메타데이터 입출력 경로가 심볼릭 링크나 NTFS 정션을 추적하지 않고 안전하게 검증하도록 정비했습니다.
- **CI 워크플로 및 SDK 정적 검사 강화**: GitHub Actions 워크플로 전반에 `persist-credentials: false`와 최소 권한 설정을 적용하고, 애드온 릴리즈 워크플로 템플릿을 `@extenra/sdk@3.7.2` 및 인자 경계 검증 기준으로 갱신했으며, `@extenra/sdk`의 정적 안전 검사 범위와 CLI 옵션 구분자(`--`) 처리를 확대했습니다.

## 개선 및 변경

- **크로스 플랫폼 검증 확대**: 업데이트 관리, 신뢰 승인 IPC, 데스크톱 설정 UI, 브라우저 파일 I/O, `@extenra/sdk` 전반의 회귀·경계 단위 테스트를 대폭 확충하고, Windows 파일 시스템 안전성 테스트 검증을 강화했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.7.1...v3.7.2
