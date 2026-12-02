# Extenra v3.9.5 (2026-12-02)

Patch release completing end-to-end filesystem and isolated-world confinement, strengthening storage/port persistence rollback semantics, improving main-process and renderer hot-path efficiency, and completing `@extenra/sdk` static verification parity and reusable workflow path validation.

## Security

- **Filesystem Confinement & Private Permissions**: Rejected disallowed colon/stream suffixes in platform path validation and archive extraction, enforced full ancestor link checks and no-follow `lstat` verification across trust policy approval, update reconciliation, configuration reading, bundle snapshotting, and PATH executable resolution, applied `0700` permissions consistently on private host directories, and rejected leading `/` absolute `addon-dir` inputs in the reusable SDK release workflow template.
- **Isolated-World & Request Boundary Hardening**: Used null-prototype/own-property descriptors and primordial helpers across renderer KV storage and secrets bindings (`keys`, `set`, `get`, `has`, `delete`), enforced a 4 MiB request body limit in the main-process `net.fetch` broker, and scoped abort requests per renderer `webContents` ID.
- **Security Policy**: Supported security updates apply to the `3.9.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.5/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.5/SECURITY.ko.md)).

## Highlights

- **Security Confinement & Isolated-World Protection**: Hardened renderer KV storage, secrets client bindings, path normalization, archive extraction, trust policy approval, update reconciliation, configuration reading, bundle snapshots, PATH lookup, private directory permissions (`0700`), network request body limits, per-window request abort isolation, and reusable workflow input validation.
- **Persistence Atomicity & SDK Verification Parity**: Enforced post-persistence commits, UTF-8 byte quota consistency, and serialized writes in renderer KV storage; added compensating disk rollback and single-batch persistence in loopback port reconciliation; and completed position-based flow-sensitive static bindings, code-point construction, inline assignment, and `Reflect` alias parity across Acorn AST and zero-dependency fallback modes.
- **Renderer & Main-Process Performance**: Added metadata fingerprint caching for Remote Bridge plugin verification and encrypted vault reads, lightweight port reservation lookups without disk I/O, shared per-document region observers, bounded mutation pending buffers with finite `maxWaitMs` flushes, precomputed batch self-mutation filtering, and cached computed theme detection.

## Changed & Performance

- **Main-Process Caching & Batch Persistence**: Cached verified plugin descriptors in Remote Bridge by `(ino, size, mtimeMs, ctimeMs)` with immediate invalidation on change, cached ciphertext metadata in the secrets vault, added lightweight `getReservedPorts()` lookup for port denial checks, and switched active-addon port reconciliation to a single atomic batch commit.
- **Renderer DOM & Theme Efficiency**: Multiplexed `observeRegion` per document onto a single shared observer, capped pending mutation buffers with bounded `maxWaitMs` scheduling to prevent IME/streaming starvation, precomputed section-action exclusions once per batch, and cached computed background theme checks with attribute/media invalidation.

## Fixed

- **Storage & Port Rollback Integrity**: Fixed UTF-8 quota mismatch, serialized concurrent storage writes, and deferred map mutation and `onDidChange` emission until persistence succeeds; rolled back in-memory and compensated on-disk port snapshots across all OS write error codes during active-addon reconciliation.
- **SDK Static Verification**: Upgraded variable tracking to position-based flow-sensitive static bindings, fixed parameter forwarding during string-keyed and computed destructuring checks in fallback mode, and achieved full Acorn/fallback parity for code-point construction, inline assignment computed properties, and `Reflect` aliases.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Restart the desktop host application after upgrading, then rebuild connected Remote Web bundles:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.4...v3.9.5

---

# Extenra v3.9.5 (한국어)

배포일: 2026-12-02

전체 경로 및 격리 월드 보안 경계를 완성하고, 저장소·포트 영속화 실패 시 상태 정합성과 보상 롤백을 강화하며, 메인 프로세스·렌더러 핫 패스 성능 최적화 및 `@extenra/sdk` 정적 검사·재사용 워크플로 입력 검증 일관성을 완성한 패치 릴리즈입니다.

## 보안 강화

- **파일 시스템 무추적 격리 및 비공개 권한 적용**: 플랫폼 경로 검사 및 아카이브 추출에서 허용되지 않은 콜론·스트림 표기를 차단하고, 신뢰 승인·업데이트 조정·설정 판독·번들 스냅샷·`PATH` 탐색 전반에 조상 디렉터리 링크 및 무추적 `lstat` 검사를 강제하며, 비공개 호스트 디렉터리에 `0700` 권한을 일관 적용하고 재사용 SDK 릴리즈 워크플로 템플릿의 선행 `/` 절대 경로 입력을 차단합니다.
- **격리 월드 및 요청 경계 보호**: 공유 격리 월드의 저장소 및 시크릿 API 응답 구성에 Null-프로토타입·Own 속성·프리모디얼 헬퍼를 적용하고, 메인 프로세스 `net.fetch` 브로커에 4 MiB 요청 본문 상한과 창(`webContents`)별 중단 요청 격리를 강제합니다.
- **보안 정책**: `3.9.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.5/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.5/SECURITY.ko.md)).

## 핵심 변경사항

- **전반적 보안 격리 및 격리 월드 보호**: 렌더러 키-값 저장소, 시크릿 클라이언트 바인딩, 플랫폼 경로 정규화, 아카이브 추출, 신뢰 정책 승인, 업데이트 조정, 설정 판독, 번들 스냅샷, `PATH` 실행 파일 탐색, 비공개 디렉터리 권한(`0700`), 네트워크 요청 본문 크기 상한, 창 단위 요청 중단 격리 및 재사용 워크플로 입력 검증을 보강했습니다.
- **영속화 원자성 및 SDK 검사 일관성 강화**: 렌더러 저장소의 영속화 성공 후 커밋·UTF-8 바이트 쿼터 일치·쓰기 직렬화를 적용하고, 루프백 포트 조정 시 단일 배치 영속화 및 디스크 보상 롤백을 구현했으며, Acorn AST와 무의존성 폴백 스캐너 간 위치 기반 흐름 민감 정적 바인딩, 코드 포인트 생성, 인라인 대입 계산 프로퍼티 및 `Reflect` 별칭 탐지를 완전히 일치시켰습니다.
- **메인 프로세스 및 렌더러 성능 최적화**: 원격 브리지 플러그인 검증과 암호화 시크릿 금고 메타데이터 캐싱, 디스크 I/O 없는 경량 포트 조회, 문서당 공유 리전 옵저버 멀티플렉싱, 상한이 있는 변경 버퍼·유한 대기 플러시, 배치 단위 셀렉터 사전 계산 및 테마 스타일 캐싱을 도입했습니다.

## 변경사항 및 성능 최적화

- **메인 프로세스 캐싱 및 단일 배치 기록**: 원격 브리지의 플러그인 검증 및 시크릿 금고 암호문 메타데이터를 파일 속성 지문 기반으로 캐싱하고 변경 시 즉시 무효화하며, 포트 충돌 제외 조회용 경량 `getReservedPorts()`를 추가하고 활성 애드온 포트 조정을 단일 배치 커밋으로 통합했습니다.
- **렌더러 DOM 및 테마 계산 효율화**: `observeRegion`을 문서당 단일 공유 옵저버로 멀티플렉싱하고, IME·연속 스트리밍 중 대기 버퍼 상한 및 유한 `maxWaitMs` 플러시를 도입했으며, 섹션 액션 제외 셀렉터를 배치당 1회만 계산하고 계산된 테마 배경 조회에 속성·미디어 변경 기반 캐싱을 적용했습니다.

## 버그 수정

- **저장소 및 포트 롤백 정합성 수정**: 렌더러 저장소의 UTF-8 바이트 단위 불일치, 동시 쓰기 경합 및 영속화 실패 시 조기 상태 반영을 수정했고, 활성 애드온 포트 조정 중 OS 쓰기 오류를 포함한 모든 실패에 대해 인메모리 상태 복구 및 디스크 파일 보상 롤백을 수행하도록 수정했습니다.
- **SDK 정적 검사 수정**: 변수 추적을 위치 기반 흐름 민감 정적 바인딩으로 고도화하고, 폴백 렉서의 문자열·계산 키 구조분해 검사 중 변수 전달 누락 오류를 수정했으며, 코드 포인트 생성·인라인 대입 계산 프로퍼티·`Reflect` 별칭을 Acorn AST와 폴백 모드 양쪽에서 동일하게 탐지합니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 업그레이드 후 데스크톱 호스트 앱을 1회 재시작하고 원격 웹(Remote Web) 번들을 다시 빌드하세요:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.4...v3.9.5
