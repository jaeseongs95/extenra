# Extenra v6.0.1

**Release Date**: 2026-12-16

Patch release for the `6.0.x` line strengthening cross-module static verification, shared-world renderer and Remote Web isolation, non-blocking async Main runtime persistence, and deterministic release packaging. All `6.0.0` users and addon authors are recommended to upgrade.

## Highlights

- **Stronger `@extenra/sdk` Cross-Module Static Verification & Convergence**: Tightens fail-closed static analysis across indirect, accessor, collection, iterator, and typed-buffer patterns while improving fixed-point convergence for large multi-file `AddonManifest.v4` bundles with zero false positives.
- **Hardened Shared-World Renderer & Remote Web Isolation**: Expands primordial isolation across built-in and host prototypes, enforces strict own-property option handling across renderer and Remote Web entry points, and enforces closed Shadow DOM isolation during cross-world coexistence.
- **Non-Blocking Async Main Runtime & Atomic Persistence Parity**: Aligns sync and async retry semantics for atomic file writes, prevents partial backup residue on write failures, ensures async installer paths avoid blocking manifest reads, and hardens Remote LAN server lifecycle teardown.
- **Synchronized `v6.0.1` Release Assets & 1-Click Install Hub**: Publishes updated `SHA256SUMS.txt`, runtime archives, and SRI-pinned Remote Web host library digests aligned to `v6.0.1`.

## Security

- Hardened `@extenra/sdk` static and cross-module graph verification to enforce strict fail-closed handling across dynamic member lookups, collection/iterator operations, accessor definitions, typed-buffer views, and analysis budget boundaries.
- Hardened shared-world renderer promise resolution and privileged UI controllers against prototype-chain tampering and inherited option injection.
- Hardened Remote Web host initialization, token entropy generation, closed Shadow DOM enforcement, and cross-world drawer coexistence against page-level interference and inherited prototype properties.
- Enforced strict cleanup on failed private configuration backup writes and consistent safe JSON parsing across desktop host patching paths.

## Changed

- Improved fixed-point widening and export-level isolation in `@extenra/sdk` so idiomatic nested object and array accumulation patterns converge deterministically without tainting unrelated safe exports.
- Completed async manifest loading and async watcher refresh wiring across Main-process installation, administration, and settings bridge pipelines.
- Aligned sync and async atomic file replacement retry counts to identical semantics and unified shared helper paths.
- Updated `v6.0.1` runtime bundles, `@extenra/sdk` distribution artifacts, and 1-Click Install Hub SRI metadata.

## Fixed

- Fixed partial zero-byte configuration backup files being left behind after disk-full or I/O write failures.
- Fixed async boot re-entrancy and post-disposal DOM teardown races in Remote Web host initialization, including draining addons registered while boot is in progress.
- Fixed concurrent `close()` resolution timing and startup error socket cleanup in the Remote LAN distribution server.
- Fixed false-positive static analysis warnings on idiomatic dynamic object traversal patterns in multi-file addons and SDK utilities.

## Compatibility & Verification

- **Minimum Runtime**: Node.js `>= 24.0.0`
- **Manifest Contract**: `AddonManifest.v4` (`schemaVersion: 4`)
- **Runtime Build SHA-8**: `3b5c11c8` (`dist/runtime/build-manifest.json`)
- **Pinned Modular Host Library SHA-256**: `2e8297ef8281167b5b547691e64012f21283233fc827d9207ebf64db4aa32359`
- **Release Assets & Checksums**: Verified via `SHA256SUMS.txt` attached to this release.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v6.0.0...v6.0.1

---

# Extenra v6.0.1 (한국어)

**배포일**: 2026-12-16

`6.0.x` 라인의 교차 모듈 정적 검증, 공유 월드 렌더러 및 원격 웹 격리, 메인 런타임 비동기 영속화, 결정적 릴리즈 패키징을 한층 강화하는 패치 릴리즈입니다. 모든 `6.0.0` 사용자와 애드온 제작자에게 업그레이드를 권장합니다.

## 핵심 변경사항

- **`@extenra/sdk` 교차 모듈 정적 검증 및 수렴성 강화**: 간접 호출, 접근자, 컬렉션·이터레이터 및 타입 버퍼 패턴 전반의 fail-closed 정적 검증을 강화하고, 대형 다중 파일 `AddonManifest.v4` 번들의 고정점 수렴 안정성과 무오탐 특성을 개선했습니다.
- **공유 월드 렌더러 및 원격 웹 격리 강화**: 내장·호스트 프로토타입 전반의 원시 참조 격리를 확장하고, 렌더러 및 원격 웹 진입점의 자체 속성(own-property) 옵션 처리와 크로스-월드 공존 시 닫힌 Shadow DOM 격리를 강제했습니다.
- **메인 런타임 비동기 I/O 및 원자적 영속화 일관성**: 원자적 파일 교체의 동기·비동기 재시도 동작을 일치시키고, 백업 쓰기 실패 시 잔여 파일 정리를 보장하며, 비동기 설치·감시 경로의 비차단 I/O 배선과 원격 LAN 서버 종료 정리를 보강했습니다.
- **`v6.0.1` 릴리즈 자산 및 1-Click 설치 허브 동기화**: `v6.0.1` 기준 `SHA256SUMS.txt`, 런타임 아카이브 및 SRI 고정 원격 웹 호스트 라이브러리 해시를 동기화했습니다.

## 보안 강화

- `@extenra/sdk` 정적·교차 모듈 그래프 분석에서 동적 프로퍼티 조회, 컬렉션·이터레이터 연산, 접근자 정의, 타입 버퍼 뷰 및 분석 예산 경계 전반을 엄격히 fail-closed 처리하도록 강화했습니다.
- 공유 월드 렌더러의 프로미스 처리와 특권 UI 컨트롤러가 프로토타입 체인 변조 및 상속 옵션 주입에 영향받지 않도록 격리했습니다.
- 원격 웹 호스트 초기화, 토큰 엔트로피 생성, 닫힌 Shadow DOM 강제 및 크로스-월드 드로어 공존 경로가 페이지 스크립트 간섭이나 상속 프로토타입 속성에 노출되지 않도록 강화했습니다.
- 비공개 설정 백업 쓰기 실패 시 불완전 파일 즉시 정리와 데스크톱 호스트 패치 경로의 안전한 JSON 파싱 일원화를 적용했습니다.

## 개선 및 변경

- `@extenra/sdk`의 고정점 확장(widening) 및 내보내기 격리를 개선해 중첩 객체·배열 누적 패턴이 무관한 안전 내보내기에 영향을 주지 않고 결정적으로 수렴하도록 개선했습니다.
- 메인 프로세스 설치·관리·설정 브리지 경로의 비동기 매니페스트 로딩 및 비동기 감시자 갱신 배선을 완료했습니다.
- 동기·비동기 원자적 파일 교체 재시도 횟수 계약을 동일하게 통일하고 공통 헬퍼 경로를 정비했습니다.
- `v6.0.1` 런타임 번들, `@extenra/sdk` 배포 산출물 및 1-Click 설치 허브 SRI 메타데이터를 갱신했습니다.

## 버그 수정

- 디스크 공간 부족이나 I/O 오류로 백업 쓰기가 중단될 때 0바이트 `.bak` 파일이 남아 이후 복구를 방해하던 문제를 수정했습니다.
- 원격 웹 호스트 초기화 중 등록된 애드온이 부트 완료 후 누락되던 문제와 폐기(`dispose`) 이후 비동기 마운트 실패 경로의 DOM 재주입 경합을 수정했습니다.
- 원격 LAN 배포 서버의 동시 `close()` 조기 완료 및 기동 중 예외 발생 시 소켓 정리 누락을 수정했습니다.
- 다중 파일 애드온과 SDK 유틸리티의 정상적인 동적 객체 순회 패턴에서 발생하던 정적 분석 오탐을 수정했습니다.

## 호환성 및 배포 정보

- **최소 런타임**: Node.js `>= 24.0.0`
- **매니페스트 계약**: `AddonManifest.v4` (`schemaVersion: 4`)
- **런타임 빌드 SHA-8**: `3b5c11c8` (`dist/runtime/build-manifest.json`)
- **모듈형 호스트 라이브러리 고정 SHA-256**: `2e8297ef8281167b5b547691e64012f21283233fc827d9207ebf64db4aa32359`
- **릴리즈 자산 및 체크섬**: 본 릴리즈에 첨부된 `SHA256SUMS.txt`로 무결성을 검증할 수 있습니다.
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v6.0.0...v6.0.1
