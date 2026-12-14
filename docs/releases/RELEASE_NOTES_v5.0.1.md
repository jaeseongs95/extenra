# Extenra v5.0.1

**Release Date**: 2026-12-14

Final maintenance, security hardening, and SDK parity release for the Extenra `5.x` line. Users running `v5.0.0` are strongly recommended to upgrade to `v5.0.1`.

## Highlights

- **Defense-in-Depth Runtime & Policy Hardening**: Enforces closed diagnostic code allowlists, stricter namespace/surface compatibility checks, bounded payload/schema traversal, and pure Node 24 atomic filesystem locking with zero legacy lockfile dependencies.
- **Faster & Sounder `@extenra/sdk` Static Analysis**: Re-architected the ESTree sink analyzer with cycle-safe graph merging and expanded sink/indirection modeling, cutting analysis latency by over 100× on realistic plugins while closing static-verification gaps.
- **Complete 1-Click Hub & Release Asset Parity**: Deterministically pins SHA-256 SRI digests on the Hub modular host library link, emits all advertised Remote Web userscripts alongside the runtime tarball in release packaging, and improves Safari hidden-section handling and light-mode contrast.
- **Supply Chain & CI Modernization**: Upgrades `@electron/asar` to `^4.3.4` (0 production audit findings), adds `LICENSE` and third-party notices to `@extenra/sdk`, pins `actions/upload-artifact` to Node 24 (`v7.0.2`), and adds production audit and standalone SDK pack smoke checks to CI.

## Upgrading & Support Lifecycle

- **End of Life for `5.x`**: `v5.0.1` is the final release of the Extenra `5.x` line. The `5.x` line is now marked **End of Life (EOL)** — general bug fixes and new features will not be backported, and only critical security defects may be addressed on an exceptional basis.
- **Next Major Line (`6.0.0`)**: Active development has moved to `6.0.0` with a clean-break modular multi-file addon architecture (`AddonManifest.v4`). See the [Security Policy](https://github.com/jaeseongs95/extenra/blob/v5.0.1/SECURITY.md) for current support status.

## Security

- Tightened structured diagnostic code normalization against arbitrary caller-supplied strings and custom error accessors.
- Enforced strict reservation of the `host` namespace across plugin identifiers and service bus registrations.
- Hardened URL syntax pre-checks, canonical host normalization, header sanitization, and unbounded secret redaction patterns against linear-time and truncation edge cases.
- Replaced third-party file locking with a pure Node 24 atomic exclusive directory lock and added full hardlink/no-follow atomic write guards across Desktop, SDK CLI, and release packaging scripts.
- Unified sound static sink verification for packed third-party Remote Web addons and added fail-closed validation against control characters in generated Userscript headers and archive entry paths.
- Scoped Main-process network abort requests per sender and plugin, ensured all Main IPC handlers return structured fail-closed diagnostics, and hardened Desktop/Remote Web UI focus, contrast, and clipboard boundaries.

## Changed

- Upgraded `@electron/asar` to `^4.3.4`, moved `ajv` to `devDependencies`, and removed `proper-lockfile` from production dependencies.
- Replaced blocking synchronous retry loops in Desktop secrets vault persistence with non-blocking async retries.
- Expanded `packages/sdk/index.d.ts` and `browser.d.ts` for full 1:1 parity with `AddonManifest.v3` (`compatibility`, `integrity`, top-level `configBridge`, typed `permissions.ui`, `uiSlots`, `isolation`, and `OverlayOptions.getTitle`).
- Updated `ag-addon` (`extenra-addon`) CLI to validate `pluginId` during `init`, fail closed when schema validators are unavailable, and include declared `mainHookScript` files and `integrity.mainHookBundleSha256` in `build`/`pack` outputs and `SHA256SUMS.txt`.
- Aligned `createTestHost()` with production host behavior for secrets byte quotas (`ERR_SECRETS_QUOTA_EXCEEDED`), update failure diagnostics, and guarded `configBridge.write()` JSON/access/CAS enforcement.
- Updated `scripts/pack-runtime-release.js` and `docs/hub/` so every advertised Remote Web channel matches a verified release asset and pinned SRI hash.
- Synchronized bilingual English/Korean reference docs (`API_V3`, `cli-reference`, `TEST_CASES`) and CI workflows.

## Fixed

- Fixed multi-document and detached-modal boundary checks in Tier-2 popup host attachment.
- Fixed Safari hidden-section visibility and keyboard focusability plus light-mode accent contrast in the 1-Click Install Hub.
- Fixed Korean localization synchronization for Remote Web drawer close labels and Desktop host UI error banners.
- Fixed UTF-8 byte-length USTAR path splitting and fail-closed validation in deterministic `.tar.gz` release archive generation.

## Compatibility & Verification

- **Minimum Runtime**: Node.js `>= 24.0.0`
- **Manifest Contract**: `AddonManifest.v3` (`schemaVersion: 3`)
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v5.0.0...v5.0.1

---

# Extenra v5.0.1 (한국어)

**배포일**: 2026-12-14

Extenra `5.x` 라인의 최종 보안 강화, SDK 정합성 개선 및 안정성 패치 릴리즈입니다. `v5.0.0` 사용자는 `v5.0.1`로 업그레이드하는 것을 권장합니다.

## 핵심 변경사항

- **심층 방어 런타임 및 정책 강화**: 닫힌 진단 코드 허용 목록, 엄격한 네임스페이스·표면 호환성 검증, 경계형 페이로드·스키마 순회 및 레거시 락 의존성 없는 순수 Node 24 원자적 파일시스템 잠금을 적용했습니다.
- **더 빠르고 건전한 `@extenra/sdk` 정적 분석기**: 순환 안전한 그래프 병합과 확장된 싱크·간접 호출 모델링을 도입하여 실제 플러그인 분석 지연을 100배 이상 단축하고 정적 검증 공백을 해소했습니다.
- **1-Click 허브 및 릴리즈 산출물 1:1 일치**: 허브의 모듈형 호스트 라이브러리 링크에 결정적 SHA-256 SRI 해시를 고정하고, 릴리즈 패키징이 안내되는 모든 원격 웹 유저스크립트를 런타임 타르볼과 함께 생성하도록 통일했으며 Safari 숨김 영역 및 라이트 모드 대비를 개선했습니다.
- **공급망 및 CI 현대화**: `@electron/asar`를 `^4.3.4`로 업그레이드(운영 의존성 취약점 0건)하고 `@extenra/sdk`에 `LICENSE`와 서드파티 고지를 포함했으며, `actions/upload-artifact`를 Node 24(`v7.0.2`)로 고정하고 CI에 운영 의존성 감사 및 단독 SDK `npm pack` 스모크 검증을 추가했습니다.

## 업그레이드 및 지원 수명주기 안내

- **`5.x` 지원 종료(EOL)**: `v5.0.1`은 Extenra `5.x` 라인의 최종 릴리즈입니다. `5.x` 버전은 **지원 종료 버전**으로 전환되어 일반 버그 수정이나 기능 추가가 제공되지 않으며, 치명적인 보안 결함에 한해서만 예외적으로 수정이 검토됩니다.
- **차기 메이저(`6.0.0`) 전환**: 신규 개발은 하위호환 없이 깔끔하게 재설계되는 다중 파일 모듈러 애드온 아키텍처(`AddonManifest.v4`) 기반 `6.0.0`으로 이동합니다. 최신 지원 정책은 [보안 정책](https://github.com/jaeseongs95/extenra/blob/v5.0.1/SECURITY.ko.md)을 참고하세요.

## 보안 강화

- 구조화 진단 코드 정규화가 임의 문자열이나 비표준 오류 접근자를 통과시키지 않도록 강화했습니다.
- 플러그인 ID 및 서비스 버스 등록 전반에서 `host` 예약 네임스페이스 격리를 강제했습니다.
- 사전 URL 구문 검증, 정규 호스트 변환, 헤더 정제 및 길이 제한 없는 시크릿 마스킹 패턴을 강화했습니다.
- 서드파티 파일 잠금을 순수 Node 24 원자적 배타 디렉터리 잠금으로 교체하고 데스크톱·SDK CLI·릴리즈 패키징 전반에 하드링크·무추적 원자적 쓰기 가드를 적용했습니다.
- 원격 웹 번들에 포함되는 서드파티 애드온에 통합 정적 싱크 분석기를 적용하고, 생성 유저스크립트 헤더와 아카이브 경로의 제어 문자·비정상 경로를 fail-closed 차단했습니다.
- 메인 프로세스 네트워크 취소 요청을 송신자·플러그인 단위로 격리하고 모든 메인 IPC 핸들러가 표준 구조화 진단을 반환하도록 정비했으며, 데스크톱·원격 웹 UI의 포커스·대비·클립보드 경계를 강화했습니다.

## 개선 및 변경

- `@electron/asar`를 `^4.3.4`로 업그레이드하고 `ajv`를 `devDependencies`로 이동했으며 `proper-lockfile`을 운영 의존성에서 제거했습니다.
- 데스크톱 시크릿 볼트 저장 재시도 경로를 비차단 비동기 방식으로 전환했습니다.
- `packages/sdk/index.d.ts`와 `browser.d.ts`를 `AddonManifest.v3` 스키마(`compatibility`, `integrity`, 최상위 `configBridge`, 타입 지정 `permissions.ui`·`uiSlots`·`isolation`, `OverlayOptions.getTitle`)와 1:1로 동기화했습니다.
- `ag-addon`(`extenra-addon`) CLI의 `init`에서 `pluginId`를 사전 검증하고, 스키마 검증기 부재 시 fail-closed 처리하며, `build`/`pack` 시 선언된 `mainHookScript`와 `integrity.mainHookBundleSha256`를 `dist/`와 `SHA256SUMS.txt`에 포함하도록 개선했습니다.
- `createTestHost()`가 시크릿 바이트 할당량(`ERR_SECRETS_QUOTA_EXCEEDED`), 업데이트 실패 진단 및 `configBridge.write()` JSON·권한·CAS 검사를 실제 호스트와 동일하게 수행하도록 정렬했습니다.
- `scripts/pack-runtime-release.js`와 `docs/hub/`를 동기화하여 허브의 모든 채널 URL이 검증된 릴리즈 산출물과 고정 SRI 해시에 1:1로 대응하도록 정비했습니다.
- 영문·한글 레퍼런스 문서(`API_V3`, `cli-reference`, `TEST_CASES`)와 CI 워크플로를 최신 코드 계약에 맞춰 갱신했습니다.

## 버그 수정

- Tier-2 팝업 호스트 연결 시 다중 문서 및 DOM 분리 모달 경계 검사를 수정했습니다.
- 1-Click 설치 허브의 Safari 숨김 섹션 표시·키보드 포커스 차단과 라이트 모드 강조색 대비를 수정했습니다.
- 원격 웹 드로어 닫기 버튼 라벨과 데스크톱 호스트 UI 오류 배너의 한국어 현지화 동기화를 수정했습니다.
- 결정적 `.tar.gz` 릴리즈 아카이브 생성 시 UTF-8 바이트 길이 기반 USTAR 경로 분할 및 fail-closed 검증을 수정했습니다.

## 호환성 및 배포 정보

- **최소 런타임**: Node.js `>= 24.0.0`
- **매니페스트 계약**: `AddonManifest.v3` (`schemaVersion: 3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v5.0.0...v5.0.1
