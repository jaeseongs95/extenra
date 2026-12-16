# Extenra v6.0.2

**Release Date**: 2026-12-16

Patch release for the `6.0.x` line adding dynamic HTTP/HTTPS loopback base-URL resolution for host post-write ConnectRPC calls (restoring compatibility with Antigravity Desktop `v2.41.1+` HTTP Language Server endpoints while preserving legacy HTTPS compatibility), preventing stale plugin update caches from advertising older or already-installed versions as available updates, and fixing in-app Remote Web bundle rebuild timeouts and false hygiene rejections on user-installed third-party addons.

## Highlights

- **Dynamic Loopback Base-URL Resolution for Host ConnectRPC**: Host profile `postWriteRpc` descriptors now support optional `baseUrlFns` (with strict loopback host, protocol, and port validation), automatically matching HTTP or HTTPS Language Server endpoints across Antigravity Desktop `v2.41.1+` and earlier versions.
- **Aligned Antigravity Desktop Profile Defaults**: Updates the Antigravity Desktop profile's `postWriteRpc` descriptor to query `getLsBaseUrl` / `getActiveLsBaseUrl` with automatic fallback to `getLsPort` / `getActiveLsPort`, and aligns `WINDOW_ORIGIN` with Antigravity `v2.41.1+` (`http://127.0.0.1`) while preserving both `http:` and `https:` renderer origin support.
- **SemVer-Verified Plugin Update Cache Reconciliation**: Reconciles cached plugin update metadata against the live installed manifest version on startup, source recording, self-update status queries, and admin UI state snapshots so downgrades or already-installed versions are never advertised as available updates.
- **Faster, Reliable In-App Remote Web Bundle Rebuilds**: Caches immutable lexical static-link scopes in `@extenra/sdk`, eliminates redundant multi-pass graph verification on identical bundled outputs, scopes Extenra public-hygiene scans to Extenra-owned host runtime outputs (preventing false rejections on third-party user addons), and increases the in-app rebuild timeout headroom to 180 seconds.
- **Synchronized `v6.0.2` Release Assets & 1-Click Install Hub**: Publishes updated `SHA256SUMS.txt`, runtime archives, npm packages (`@extenra/host@6.0.2`, `@extenra/sdk@6.0.2`), and SRI-pinned Remote Web host library digests aligned to `v6.0.2`.

## Security

- Enforced strict fail-closed loopback validation on dynamically resolved `postWriteRpc` base URLs, allowing only `http:`/`https:` schemes, loopback hosts (`127.0.0.1`, `localhost`, `::1`), explicit valid ports (`1..65535`), and empty credentials/path/query/fragment segments.

## Added

- Added optional `baseUrlFns` / `baseUrlGetters` support to loopback post-write ConnectRPC descriptors, allowing host profiles to resolve dynamic `http:` or `https:` loopback endpoints at runtime with automatic fallback to `portFns` + `protocol`.

## Changed

- Updated the default `antigravity-desktop` profile's `antigravity:mcp-config` `postWriteRpc` descriptor to declare `baseUrlFns: ['getLsBaseUrl', 'getActiveLsBaseUrl']` ahead of `portFns`, and updated its default `WINDOW_ORIGIN` constant to `http://127.0.0.1` while retaining `['http:', 'https:']` in `allowedUrlProtocols`.
- Updated `v6.0.2` runtime bundles, `@extenra/sdk` distribution artifacts, and 1-Click Install Hub SRI metadata.

## Fixed

- Fixed `ERR_HOST_REFRESH_REQUEST_FAILED` failures on Antigravity Desktop `v2.41.1+` when invoking post-write MCP refresh and config scope actions (`get-states`, `refresh-server`, and OAuth actions) against HTTP loopback Language Server endpoints.
- Fixed stale plugin update cache entries displaying an older cached version as an available update immediately after upgrading or re-registering an addon locally prior to the next background update poll.
- Fixed in-app Remote Web bundle rebuild failures caused by redundant multi-pass static verification exceeding the previous 60-second CLI timeout and by applying Extenra's internal repository hygiene scan to locally installed third-party addon code.

## Compatibility & Verification

- **Minimum Runtime**: Node.js `>= 24.0.0`
- **Manifest Contract**: `AddonManifest.v4` (`schemaVersion: 4`)
- **Runtime Build SHA-8**: `635091f7` (`dist/runtime/build-manifest.json`)
- **Pinned Modular Host Library SHA-256**: `c994ecd6ddd5aefdc2b9836baada38cd269c3bc8d6468a546736e7ce6c3bde69`
- **Release Assets & Checksums**: Verified via `SHA256SUMS.txt` attached to this release.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v6.0.1...v6.0.2

---

# Extenra v6.0.2 (한국어)

**배포일**: 2026-12-16

`6.0.x` 라인의 패치 릴리즈로, 호스트 쓰기 후 ConnectRPC 호출에 동적 HTTP/HTTPS 루프백 기준 URL(`baseUrlFns`) 해석을 추가해 Antigravity Desktop `v2.41.1+`의 HTTP Language Server와 기존 HTTPS 버전을 모두 호환하도록 수정하고, 오래된 플러그인 업데이트 캐시가 설치 버전보다 낮거나 같은 버전을 업데이트 가능으로 표시하던 문제와 인앱 원격 웹 번들 재빌드 타임아웃·서드파티 애드온 오차단 문제를 해결했습니다.

## 핵심 변경사항

- **호스트 ConnectRPC 동적 루프백 기준 URL 해석**: 호스트 프로필 `postWriteRpc` 선언에 선택 필드 `baseUrlFns`(엄격한 루프백 호스트·프로토콜·포트 검증 포함)를 지원해 Antigravity Desktop `v2.41.1+`의 HTTP 엔드포인트와 구버전 HTTPS 엔드포인트를 모두 자동 호환합니다.
- **Antigravity Desktop 기본 프로필 정렬**: `antigravity-desktop` 프로필의 `postWriteRpc`에서 `getLsBaseUrl` / `getActiveLsBaseUrl`을 우선 참조하고 미제공 시 기존 `getLsPort` / `getActiveLsPort`로 폴백하도록 변경했으며, `WINDOW_ORIGIN` 기본값을 `http://127.0.0.1`로 맞추고 `http:`·`https:` 렌더러 오리진 호환을 모두 유지했습니다.
- **SemVer 기반 플러그인 업데이트 캐시 정합성 보정**: 호스트 기동, 플러그인 소스 기록, 자기 업데이트 상태 조회 및 설정 관리자 스냅샷 생성 시 캐시된 업데이트 정보를 실제 설치 매니페스트 버전과 SemVer로 재비교해 다운그레이드나 동일 버전이 업데이트 가능으로 표시되지 않도록 수정했습니다.
- **인앱 원격 웹 번들 재빌드 고속화 및 안정화**: `@extenra/sdk`의 불변 어휘 스코프 베이스 캐싱과 동일 출력물에 대한 중복 그래프 검증 제거로 다중 v4 애드온 재빌드 성능을 대폭 개선하고, Extenra 자체 공개 위생 검사를 호스트 런타임 산출물로 한정해 사용자 설치 서드파티 애드온의 오차단을 방지하며 재빌드 타임아웃 여유를 180초로 상향했습니다.
- **`v6.0.2` 릴리즈 자산 및 1-Click 설치 허브 동기화**: `v6.0.2` 기준 `SHA256SUMS.txt`, 런타임 아카이브, npm 패키지(`@extenra/host@6.0.2`, `@extenra/sdk@6.0.2`) 및 SRI 고정 원격 웹 호스트 라이브러리 해시를 동기화했습니다.

## 보안 강화

- 동적으로 해석되는 `postWriteRpc` 기준 URL에 대해 `http:`/`https:` 스킴, 루프백 호스트(`127.0.0.1`, `localhost`, `::1`), 유효한 명시적 포트(`1..65535`), 빈 자격증명·경로·쿼리·프래그먼트만 허용하는 엄격한 fail-closed 검증을 적용했습니다.

## 신규 기능

- 루프백 쓰기 후 ConnectRPC 명세에 선택 필드 `baseUrlFns` / `baseUrlGetters`를 추가해, 런타임에 동적 `http:`/`https:` 루프백 엔드포인트를 안전하게 해석하고 미제공 시 기존 `portFns` + `protocol`로 자동 폴백할 수 있도록 지원합니다.

## 개선 및 변경

- 기본 `antigravity-desktop` 프로필의 `antigravity:mcp-config` `postWriteRpc`에 `baseUrlFns: ['getLsBaseUrl', 'getActiveLsBaseUrl']`을 추가하고 기본 `WINDOW_ORIGIN`을 `http://127.0.0.1`로 갱신했습니다(`allowedUrlProtocols`는 `['http:', 'https:']` 유지).
- `v6.0.2` 런타임 번들, `@extenra/sdk` 배포 산출물 및 1-Click 설치 허브 SRI 메타데이터를 갱신했습니다.

## 버그 수정

- Antigravity Desktop `v2.41.1+`의 HTTP 루프백 Language Server 환경에서 쓰기 후 MCP 갱신 및 스코프 액션(`get-states`, `refresh-server`, OAuth 액션 등)이 `ERR_HOST_REFRESH_REQUEST_FAILED`로 실패하던 문제를 수정했습니다.
- 애드온을 상위 버전으로 업그레이드하거나 로컬 재등록한 직후 다음 백그라운드 폴링이 돌기 전까지 과거 캐시된 하위 버전이 업데이트 가능 배지 및 버튼으로 표시되던 문제를 수정했습니다.
- 인앱 원격 웹 번들 재빌드 시 중복 정적 분석으로 기존 60초 CLI 제한을 초과하거나, Extenra 내부 공개 위생 검사가 로컬 사용자 설치 서드파티 애드온 코드에 적용되어 빌드가 중단되던 문제를 수정했습니다.

## 호환성 및 배포 정보

- **최소 런타임**: Node.js `>= 24.0.0`
- **매니페스트 계약**: `AddonManifest.v4` (`schemaVersion: 4`)
- **런타임 빌드 SHA-8**: `635091f7` (`dist/runtime/build-manifest.json`)
- **모듈형 호스트 라이브러리 고정 SHA-256**: `c994ecd6ddd5aefdc2b9836baada38cd269c3bc8d6468a546736e7ce6c3bde69`
- **릴리즈 자산 및 체크섬**: 본 릴리즈에 첨부된 `SHA256SUMS.txt`로 무결성을 검증할 수 있습니다.
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v6.0.1...v6.0.2
