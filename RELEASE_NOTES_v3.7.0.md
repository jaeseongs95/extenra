# Extenra v3.7.0

Release Date: 2026-12-01

Trusted-asset-only self-updates for the Extenra host runtime, verified auto-updates and source binding for installed plugins, and a self-scoped `ctx.updates` framework API across CLI, Desktop UI, and `@extenra/sdk`.

## Highlights

- **Strict Trusted Asset Verification for Installs & Updates**: Both new GitHub installations (`--install-github`) and updates now enforce `trusted-sources.json` allowlists, non-draft immutable GitHub Releases, GitHub asset digests / `SHA256SUMS.txt` integrity checks, and optional detached Ed25519 signature verification.
- **Host Runtime Self-Updater**: Checks verified `jaeseongs95/extenra` releases, verifies every runtime bundle entry in `build-manifest.json`, stages into an immutable `runtime/<buildSha8>/` directory, preserves a `.prev.js` fallback shim, and atomically swaps `addon-host-loader.js`.
- **Per-Plugin Auto-Update & Framework API (`ctx.updates`)**: Binds each installed plugin to its trusted GitHub source in `plugin-sources.json`, prevents SemVer downgrades and cross-plugin overwrites, preserves plugin `data/`, and exposes a self-scoped `ctx.updates` API (`getStatus`, `check`, `requestUpdate`, `onStatusChange`).

## Upgrading & Breaking Changes

- By default, `trusted-sources.json` enforces `requireImmutableRelease: true` and allows `jaeseongs95` as the default trusted owner. Installing unapproved owners/repositories or mutable branch tarballs now requires explicitly registering the source (`extenra trust-source add-owner` / `add-repo`) or updating policy in the Desktop Settings UI.
- Recommended upgrade for existing installations:

```bash
node ./bin/addon-host.js --upgrade
node ./bin/addon-host.js update bind <pluginId> <owner/repo>
```

## Security

- Enforced `trusted-sources.json` allowlist verification (`trustedOwners`, `trustedRepos`, optional `allowedPluginIds`, optional Ed25519 `publicKeyPem`) before issuing network downloads for both new installs and updates.
- Enforced release metadata verification (draft releases and unapproved prereleases blocked by default), archive/asset SHA-256 digest and `SHA256SUMS.txt` verification, anti-downgrade SemVer checks, and `pluginId` immutability across plugin updates.
- Preserved mandatory desktop host approval (`trust-policy.json` SHA-256 confirm panel) after every `trusted` plugin update.
- Scoped `ctx.updates` strictly to the calling plugin's own verified metadata without accepting arbitrary repository URLs or cross-plugin targets.

## Added

- **`ctx.updates` API & `AddonManifest.v3.update`**: Added `getStatus()`, `check()`, `requestUpdate()`, and `onStatusChange(cb)` on `AddonContextV3` (`support: false` / `ERR_UPDATE_DESKTOP_ONLY` on Remote Web), plus optional `AddonManifest.v3.update` metadata and `@extenra/sdk` TypeScript definitions & `createTestHost` helpers.
- **Host Self-Updater & Release Packager**: Added staged runtime self-update verification and deterministic release packager (`npm run pack:runtime`) emitting `extenra-runtime-v<version>.tar.gz`, `antigravity-remote-host.lib.js`, `SHA256SUMS.txt`, and optional `SHA256SUMS.txt.sig`.
- **Desktop Settings UI Update Controls**: Added Extenra Framework Auto-Update card, pending restart banner, trusted source owner/repository editor, and per-addon GitHub source binding & update actions.
- **Host CLI Commands**: Added `extenra update check|host|plugin|bind` and `extenra trust-source list|add-owner|remove-owner|add-repo|remove-repo`.

## Compatibility & Verification

- Node.js >= 20.0.0, `AddonManifest` v1 / v2 / v3 (`minHostVersion` enforced)
- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.6.0...v3.7.0

---

# Extenra v3.7.0 (한국어)

배포일: 2026-12-01

신뢰할 수 있는 릴리즈 자산만 허용하는 Extenra 호스트 자체 자동 업데이트, 플러그인별 소스 연결 및 자동 업데이트, 그리고 자기 자신 범위로 제한된 `ctx.updates` 프레임워크 API를 CLI·데스크톱 설정 UI·`@extenra/sdk` 전반에 추가했습니다.

## 핵심 변경사항

- **신규 설치 및 업데이트 통합 신뢰 자산 검증**: `--install-github` 신규 설치와 모든 자동 업데이트에서 `trusted-sources.json` 허용 목록, 비초안 불변 GitHub Release, GitHub 자산 다이제스트 / `SHA256SUMS.txt` 무결성 검증, 선택적 Ed25519 분리 서명 검증을 기본 강제합니다.
- **Extenra 호스트 자체 업데이트**: 검증된 `jaeseongs95/extenra` 릴리즈를 조회한 뒤 `build-manifest.json`의 모든 런타임 파일을 재해싱하여 불변 `runtime/<buildSha8>/` 경로에 스테이징하고, `.prev.js` 롤백 백업을 보존한 채 `addon-host-loader.js`를 원자적으로 교체합니다.
- **플러그인별 자동 업데이트 및 `ctx.updates` API**: 설치된 플러그인의 신뢰 소스를 `plugin-sources.json`에 고정하고 SemVer 다운그레이드 및 타 플러그인 덮어쓰기를 차단하며 `data/`를 보존합니다. 플러그인에는 자기 자신 전용 `ctx.updates`(`getStatus`, `check`, `requestUpdate`, `onStatusChange`) API를 제공합니다.

## 업그레이드 안내 및 호환성 변경

- 기본 정책(`trusted-sources.json`)은 `requireImmutableRelease: true`를 적용하며 기본 신뢰 소유자로 `jaeseongs95`만 허용합니다. 다른 소유자/저장소 또는 브랜치 아카이브를 설치하려면 CLI(`extenra trust-source add-owner` / `add-repo`) 또는 데스크톱 설정 UI에서 소스를 먼저 등록해야 합니다.
- 기존 설치 환경 업그레이드 권장 명령:

```bash
node ./bin/addon-host.js --upgrade
node ./bin/addon-host.js update bind <pluginId> <owner/repo>
```

## 보안 강화

- 신규 설치 및 업데이트 모두 네트워크 다운로드 전에 `trusted-sources.json` 허용 목록(`trustedOwners`, `trustedRepos`, 선택적 `allowedPluginIds`, 선택적 Ed25519 `publicKeyPem`) 검증을 선행하도록 강화했습니다.
- 비초안 릴리즈 메타데이터 검증(초안 및 미허용 프리릴리즈 기본 차단), 아카이브/자산 SHA-256 다이제스트 및 `SHA256SUMS.txt` 일치 검증, SemVer 다운그레이드 방지, 업데이트 전후 `pluginId` 고정 검증을 적용했습니다.
- `trusted` 플러그인 업데이트 후에도 `trust-policy.json` SHA-256 재승인 게이트가 유지되도록 보장했습니다.
- `ctx.updates`는 호출 플러그인 자신의 검증된 메타데이터 범위에서만 동작하며 임의 URL 전달이나 타 플러그인 업데이트 조작을 허용하지 않습니다.

## 신규 기능

- **`ctx.updates` API 및 `AddonManifest.v3.update`**: `AddonContextV3`에 `getStatus()`, `check()`, `requestUpdate()`, `onStatusChange(cb)` 메서드를 추가하고(Remote Web에서는 `supported: false` / `ERR_UPDATE_DESKTOP_ONLY` 반환), 매니페스트의 선택적 `update` 메타데이터 및 `@extenra/sdk` 타입·`createTestHost` 지원을 추가했습니다.
- **호스트 자체 업데이터 및 릴리즈 패키저**: 스테이징 자체 업데이트 검증기 및 `extenra-runtime-v<version>.tar.gz`, `antigravity-remote-host.lib.js`, `SHA256SUMS.txt`, 선택적 `SHA256SUMS.txt.sig`를 생성하는 결정적 패키저(`npm run pack:runtime`)를 추가했습니다.
- **데스크톱 설정 UI 업데이트 패널**: Extenra 프레임워크 자동 업데이트 카드, 재시작 필요 배너, 신뢰 소스 소유자/저장소 편집기, 애드온별 GitHub 소스 연결 및 업데이트 버튼을 추가했습니다.
- **호스트 CLI 명령 추가**: `extenra update check|host|plugin|bind` 및 `extenra trust-source list|add-owner|remove-owner|add-repo|remove-repo` 명령을 추가했습니다.

## 호환성 및 배포 정보

- Node.js >= 20.0.0, `AddonManifest` v1 / v2 / v3 (`minHostVersion` 준수)
- 모든 릴리즈 바이너리 및 아카이브는 함께 제공되는 `SHA256SUMS.txt`로 검증할 수 있습니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.6.0...v3.7.0
