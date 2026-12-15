# Extenra v6.0.0

**Release Date**: 2026-12-15

Major clean-break release introducing Extenra's multi-file modular renderer addon architecture (`AddonManifest.v4`), cross-module static analysis, zero-dependency ESM-to-CJS build support, and comprehensive async filesystem and runtime hardening.

## Highlights

- **Multi-File Modular Renderer Addons (`AddonManifest.v4`)**: Replaces the legacy single-file renderer bundle model with structured multi-file CommonJS renderer bundles (`rendererBundle`) supporting up to 128 files and 8 MiB total size, verified once in memory with deterministic SHA-256 hashing and isolated module execution across Desktop (Electron World 998) and Remote Web surfaces.
- **Cross-Module Static Analysis & `--from-esm` in `@extenra/sdk`**: Adds whole-graph cross-module sink analysis (`analyzeModuleGraph`), zero-dependency ESM-to-CJS transpilation (`ag-addon build --from-esm`), and `createTestHost().mountPluginDir()` for realistic multi-file bundle testing.
- **Non-Blocking Async Main Runtime & Single-Boundary Platform Policy**: Migrates Main-process installer, updater, admin service, port allocator, and renderer bundle snapshot pipelines to non-blocking async filesystem I/O while centralizing host OS detection strictly inside host profile contracts.
- **Hardened Execution, Packaging & Supply Chain**: Upgrades `acorn` to `^8.19.2` and `electron` to `^45.7.0` (0 production audit findings), preserves exact SHA-256 SRI parity between the 1-Click Install Hub and live release assets, and enforces cross-OS path confinement across Windows, macOS, and Linux.

## Upgrading & Breaking Changes

- **Clean Break (`AddonManifest.v4` Only)**: Legacy `schemaVersion: 1`, `2`, and `3` manifests and single-file `rendererScript` entries are **removed** and fail closed at load time. Migrate existing addons to `schemaVersion: 4` with `rendererBundle: { format: "cjs", rootDir, entryFile }` and `integrity.rendererBundleSha256`.
- **`@extenra/sdk` v6.0.0 Contract**: Update `@extenra/sdk` to `^6.0.0` and rebuild addons with `ag-addon build` (or `ag-addon build --from-esm` for ESM sources) and `ag-addon pack` to generate `AddonManifest.v4` bundles and updated `SHA256SUMS.txt`.
- **Support Lifecycle (`5.x` End of Life)**: `6.0.x` is now the active supported release line. `5.x` (`v5.0.1`) is **End of Life (EOL)** — general bug fixes and features will not be backported. See the [Security Policy](https://github.com/jaeseongs95/extenra/blob/v6.0.0/SECURITY.md) for full details.

## Security

- Enforced single-read in-memory snapshotting (`snapshotRendererBundleInMemory` / `snapshotRendererBundleInMemoryAsync`) with strict symlink, junction, hardlink, case-collision, Windows reserved-name, and `data/`/`mainHook` overlap rejection.
- Hardened modular bundle execution and emission (`runStagedModuleBundle`, `plugin-module-emitter`, and Remote Web AST verification) with prototype-immune module registries, raw closure-breakout sequence guards, frozen JSON exports, and `GM_*` lexical shadowing.
- Strengthened `@extenra/sdk` static sink and cross-module graph analysis to fail closed on dynamic prototype chains, stateful/literal string-replace callbacks, non-linear regex unions, and cross-module sink indirection.
- Hardened atomic `dist/` directory swap cleanup in `ag-addon` against pre-existing symlinks and hardlinks, and enforced strict fail-closed validation in trust-policy storage (`schemaVersion: 2`).

## Added

- Added `AddonManifest.v4` schema (`schemas/addon-manifest.v4.schema.json`) and modular `rendererBundle` support across Desktop, Remote Web, Local Bridge, and Admin surfaces.
- Added cross-module graph analyzer (`analyzeModuleGraph`) and zero-dependency Acorn-based ESM-to-CJS transpiler (`--from-esm`) in `@extenra/sdk`.
- Added `mountPluginDir()` to `createTestHost()` and updated `packages/sdk/index.d.ts` and `browser.d.ts` for full `AddonManifest.v4` TypeScript parity.
- Added deterministic release packaging and 1-Click Install Hub channels aligned to `v6.0.0` with pinned SHA-256 SRI digests.

## Changed

- Migrated Main-process addon installation, update management, host admin service, loopback port allocation, and renderer bundle snapshotting to non-blocking async filesystem I/O.
- Centralized host platform detection and update-survival `detectOnly` policy behind the host profile contract, eliminating hardcoded OS branches from core, adapter, and Main runtime layers.
- Upgraded `acorn` to `^8.19.2` and `electron` to `^45.7.0`, and aligned CI workflows for 3-OS (`ubuntu-latest`, `macos-latest`, `windows-latest`) v6 verification with optional registry mirror support.
- Updated bilingual English/Korean documentation (`README`, `API_V3`, `cli-reference`, `security-model`, `TEST_CASES`, `ADR-0002`, and `SECURITY`) for `v6.0.0` and `AddonManifest.v4`.

## Removed

- Removed legacy `AddonManifest.v1`/`v2`/`v3` compatibility paths and single-file `rendererScript` loading in favor of `AddonManifest.v4` modular bundles.

## Fixed

- Fixed host profile `detectOnly` policy lookup during Electron host reconciliation so custom and platform-specific profiles are honored accurately.
- Fixed structured diagnostic code preservation on bundle snapshot errors and null-prototype error formatting in renderer storage.
- Fixed canonical path handling across Windows 8.3 short paths, macOS `/private/var`, and Linux filesystems during bundle confinement verification.

## Compatibility & Verification

- **Minimum Runtime**: Node.js `>= 24.0.0`
- **Manifest Contract**: `AddonManifest.v4` (`schemaVersion: 4`)
- **Runtime Build SHA-8**: `540b7657` (`dist/runtime/manifest.json`)
- **Pinned Modular Host Library SHA-256**: `af629be7b81d37813e9f76405252b85588d0bcdf6c549d67309c8588c427287a`
- **Release Assets & Checksums**: Verified via `SHA256SUMS.txt` attached to this release.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v5.0.1...v6.0.0

---

# Extenra v6.0.0 (한국어)

**배포일**: 2026-12-15

다중 파일 모듈러 렌더러 애드온 아키텍처(`AddonManifest.v4`), 교차 모듈 정적 분석, 무의존 ESM-to-CJS 빌드 지원, 그리고 비동기 파일시스템 및 런타임 심층 보안을 도입하는 Extenra의 메이저 릴리즈입니다.

## 핵심 변경사항

- **다중 파일 모듈러 렌더러 애드온 (`AddonManifest.v4`)**: 기존 단일 파일 렌더러 번들 구조를 대체하는 다중 파일 CommonJS 렌더러 번들(`rendererBundle`, 최대 128개 파일·총 8 MiB)을 도입했습니다. 번들 전체를 메모리에서 1회 스냅샷 검증하고 결정적 SHA-256 해시와 격리 모듈 실행을 데스크톱(Electron World 998)과 원격 웹 양쪽에 일관 적용합니다.
- **`@extenra/sdk` 교차 모듈 정적 분석 및 `--from-esm` 지원**: 전체 모듈 그래프 대상 정적 싱크 분석(`analyzeModuleGraph`), 외부 번들러 의존성 없는 ESM-to-CJS 변환(`ag-addon build --from-esm`), 다중 파일 번들 테스트를 위한 `createTestHost().mountPluginDir()`를 추가했습니다.
- **비차단 비동기 메인 런타임 및 단일 경계 플랫폼 정책**: 메인 프로세스의 애드온 설치기·업데이트 관리자·호스트 관리 서비스·루프백 포트 할당기·렌더러 번들 스냅샷 경로를 비동기 파일시스템 I/O로 전환하고, OS 판별 경계를 호스트 프로필 계약 내부로 일원화했습니다.
- **실행·패키징·공급망 강화**: `acorn` `^8.19.2` 및 `electron` `^45.7.0`으로 업그레이드(운영 의존성 취약점 0건)하고, 1-Click 설치 허브와 실제 릴리즈 자산 간 SHA-256 SRI 일치를 유지하며 Windows·macOS·Linux 전 플랫폼 경로 격리 검증을 강화했습니다.

## 업그레이드 안내 및 호환성 변경

- **하위호환 제거 (`AddonManifest.v4` 단독 지원)**: 기존 `schemaVersion: 1`, `2`, `3` 매니페스트 및 단일 파일 `rendererScript` 로딩 경로가 **제거**되어 로드 시 즉시 fail-closed 차단됩니다. 기존 애드온은 `schemaVersion: 4`, `rendererBundle: { format: "cjs", rootDir, entryFile }`, `integrity.rendererBundleSha256` 형식으로 전환해야 합니다.
- **`@extenra/sdk` v6.0.0 업그레이드**: `@extenra/sdk`를 `^6.0.0`으로 업데이트한 뒤 `ag-addon build`(ESM 소스는 `ag-addon build --from-esm`)와 `ag-addon pack`으로 `AddonManifest.v4` 번들 및 `SHA256SUMS.txt`를 재생성하세요.
- **지원 수명주기 (`5.x` 지원 종료)**: 이제 `6.0.x`가 공식 지원 라인입니다. `5.x`(`v5.0.1`)는 **지원 종료(EOL)** 상태로 일반 버그 수정 및 기능 백포트가 제공되지 않습니다. 자세한 정책은 [보안 정책](https://github.com/jaeseongs95/extenra/blob/v6.0.0/SECURITY.ko.md)을 참고하세요.

## 보안 강화

- 단일 읽기 메모리 스냅샷(`snapshotRendererBundleInMemory` / `snapshotRendererBundleInMemoryAsync`)에서 심볼릭 링크·정션·하드링크·대소문자 충돌·Windows 예약 파일명 및 `data/`·`mainHook` 경로 겹침을 엄격히 차단했습니다.
- 모듈러 번들 실행·직렬화(`runStagedModuleBundle`, `plugin-module-emitter`, 원격 웹 AST 검증)에 프로토타입 오염 내성 레지스트리, 클로저 탈출 시퀀스 차단, 불변 JSON 내보내기, `GM_*` 렉시컬 섀도잉을 적용했습니다.
- `@extenra/sdk` 정적 싱크 및 교차 모듈 그래프 분석기가 동적 프로토타입 체인, 상태 변경·리터럴 문자열 치환 콜백, 비선형 정규식 분기 조합, 교차 모듈 간접 싱크 경로를 fail-closed 차단하도록 강화했습니다.
- `ag-addon`의 원자적 `dist/` 교체 정리 단계에서 기존 심볼릭 링크·하드링크를 거부하도록 보강하고, 신뢰 정책 저장소(`schemaVersion: 2`)의 fail-closed 검증을 강화했습니다.

## 신규 기능

- `AddonManifest.v4` 스키마(`schemas/addon-manifest.v4.schema.json`)와 데스크톱·원격 웹·로컬 브리지·관리자 표면 전반의 모듈러 `rendererBundle` 지원을 추가했습니다.
- `@extenra/sdk`에 교차 모듈 그래프 분석기(`analyzeModuleGraph`)와 Acorn 기반 무의존 ESM-to-CJS 트랜스파일러(`--from-esm`)를 추가했습니다.
- `createTestHost().mountPluginDir()`를 추가하고 `packages/sdk/index.d.ts`·`browser.d.ts`를 `AddonManifest.v4` 계약과 1:1로 동기화했습니다.
- 결정적 릴리즈 패키징 산출물과 `v6.0.0` 기준 SHA-256 SRI 고정 1-Click 설치 허브 채널을 정비했습니다.

## 개선 및 변경

- 메인 프로세스 애드온 설치·업데이트 관리·호스트 관리 서비스·루프백 포트 할당·렌더러 번들 스냅샷 경로를 비차단 비동기 파일시스템 I/O로 전환했습니다.
- 호스트 플랫폼 판별과 업데이트 생존 `detectOnly` 정책을 호스트 프로필 계약 뒤로 통합해 코어·어댑터·메인 런타임 계층의 하드코딩된 OS 분기를 제거했습니다.
- `acorn` `^8.19.2` 및 `electron` `^45.7.0`으로 업그레이드하고, 3-OS(`ubuntu-latest`, `macos-latest`, `windows-latest`) v6 검증 및 선택적 레지스트리 미러를 지원하도록 CI 워크플로를 정비했습니다.
- 영문·한글 공식 문서(`README`, `API_V3`, `cli-reference`, `security-model`, `TEST_CASES`, `ADR-0002`, `SECURITY`)를 `v6.0.0` 및 `AddonManifest.v4` 기준으로 전면 동기화했습니다.

## 제거

- `AddonManifest.v4` 모듈러 번들 단일 체계 전환에 따라 레거시 `AddonManifest.v1`/`v2`/`v3` 호환 경로 및 단일 파일 `rendererScript` 로더를 제거했습니다.

## 버그 수정

- Electron 호스트 복구(reconcile) 시 활성 호스트 프로필의 `detectOnly` 정책이 정확히 조회·적용되도록 수정했습니다.
- 번들 스냅샷 오류 시 구조화 진단 코드 원형 보존과 렌더러 스토리지의 `null`-프로토타입 예외 포맷 처리를 수정했습니다.
- Windows 8.3 단축 경로, macOS `/private/var`, Linux 파일시스템 간 번들 경계 검증의 정규 경로 처리를 일치시켰습니다.

## 호환성 및 배포 정보

- **최소 런타임**: Node.js `>= 24.0.0`
- **매니페스트 계약**: `AddonManifest.v4` (`schemaVersion: 4`)
- **런타임 빌드 SHA-8**: `540b7657` (`dist/runtime/manifest.json`)
- **모듈형 호스트 라이브러리 고정 SHA-256**: `af629be7b81d37813e9f76405252b85588d0bcdf6c549d67309c8588c427287a`
- **릴리즈 자산 및 체크섬**: 본 릴리즈에 첨부된 `SHA256SUMS.txt`로 무결성을 검증할 수 있습니다.
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v5.0.1...v6.0.0
