# Extenra v3.9.6 (2026-12-03)

Patch release strengthening atomic write error handling and ancestor directory verification across Remote Bridge, bundle verification, and update hooks, improving branch-aware static analysis parity in `@extenra/sdk`, serializing TTL expiry persistence in renderer storage, and completing Korean translations across reference documentation.

## Security

- **Filesystem & Ancestor Confinement**: Wrapped pre-write path checks and directory creation inside fail-closed atomic write recovery across host file utilities and loopback port snapshotting, added full ancestor link verification in Remote Bridge stat fingerprinting and cache-miss path checks, rejected symlink or junction bundle entries prior to realpath resolution, enforced explicit `0700` permissions in file-locking helpers, and replaced existence-based checks in update survival handoffs with no-follow stat validation and atomic cancel signaling.
- **Manifest & Workflow Input Validation**: Rejected disallowed colons and reserved platform device segment names in core manifest entry validation and `@extenra/sdk` path checks, and blocked empty directory inputs in the reusable SDK release workflow template.
- **Static Scanner Parity (`@extenra/sdk`)**: Preserved union candidate bindings across conditional branches, loops, logical operators, and nested function scopes in both Acorn AST and fallback lexer modes, and synchronized bracket-notation static character conversion and default-parameter alias detection across both modes.
- **Security Policy**: Supported security updates apply to the `3.9.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.6/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.6/SECURITY.ko.md)).

## Highlights

- **Fail-Closed Atomic Persistence & Concurrency**: Ensured storage write errors across setup and ancestor checks cleanly trigger rollback in port allocation and atomic writers, and serialized TTL expiry cleanup persistence through the per-bucket write queue alongside `set` and `setMany`.
- **Prototype-Safe Section Action Batching & Abort Consistency**: Used descriptor-safe append operations in section-action exclusion batching and normalized long request IDs consistently between `net.fetch` initiation and cancellation.
- **Bilingual Documentation Parity**: Added Korean documentation for the AddonManifest v1 contract specification and the core verification test matrix, linked cleanly from the bilingual documentation indexes.

## Fixed

- **Network Abort & Storage Concurrency**: Fixed abort key normalization mismatch for long request IDs in the main-process fetch broker and prevented out-of-order disk persistence when read-path TTL expiry pruning overlapped concurrent storage writes.
- **Permission & Path Consistency**: Enforced consistent `0700` directory creation modes in locking helpers and aligned relative entry validation across core manifest checks and `@extenra/sdk` CLI packaging.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.5...v3.9.6

---

# Extenra v3.9.6 (한국어)

배포일: 2026-12-03

원격 브리지·번들 검증·업데이트 훅 전반의 원자적 쓰기 오류 처리 및 조상 디렉터리 검증을 보강하고, `@extenra/sdk` 정적 스캐너의 분기 인식 분석 및 양 모드 일관성을 개선하며, 렌더러 저장소 TTL 만료 정리 직렬화와 레퍼런스 문서 한국어 대응본을 완성한 패치 릴리즈입니다.

## 보안 강화

- **파일 시스템 및 조상 디렉터리 격리 강화**: 호스트 파일 유틸리티와 루프백 포트 스냅샷 저장 시 사전 경로 검사·디렉터리 생성 실패까지 포함한 fail-closed 오류 반환 및 보상 롤백을 보장하고, 원격 브리지 파일 지문 조회와 캐시 미스 경로에 조상 디렉터리 링크 검증을 추가했으며, 번들 스냅샷 시 `realpath` 해석 이전에 심볼릭 링크·정션을 거부하고, 파일 잠금 도우미 디렉터리에 `0700` 권한을 명시 적용하며, 업데이트 생존 훅의 존재 여부 검사를 무추적 상태 검증 및 원자적 취소 쓰기로 전환했습니다.
- **매니페스트 및 워크플로 입력 검증 강화**: 코어 매니페스트 엔트리 검증과 `@extenra/sdk` 경로 검사에서 허용되지 않는 콜론 및 플랫폼 예약 장치명 세그먼트를 거부하고, 재사용 SDK 릴리즈 워크플로 템플릿에서 빈 문자열 디렉터리 입력을 차단했습니다.
- **정적 스캐너 일관성 강화 (`@extenra/sdk`)**: Acorn AST와 무의존성 폴백 렉서 양쪽에서 조건 분기·반복문·논리 연산·중첩 함수 범위 내 재할당 시 기존 위험 후보 합집합을 보존하도록 개선하고, 대괄호 표기 문자 코드 변환 및 기본 매개변수 별칭 감지를 양 모드에서 일치시켰습니다.
- **보안 정책**: `3.9.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.6/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.6/SECURITY.ko.md)).

## 핵심 변경사항

- **fail-closed 원자적 영속화 및 동시성 직렬화**: 포트 할당 및 원자적 파일 유틸리티의 사전 디렉터리·경로 검사 오류가 예외 전파 없이 롤백으로 이어지도록 보장하고, 렌더러 저장소 읽기 경로의 TTL 만료 정리 영속화도 버킷 직렬화 큐를 경유하도록 통합했습니다.
- **프로토타입 안전 섹션 액션 배치 및 요청 중단 일치**: 섹션 액션 제외 목록 구성에 디스크립터 안전 추가 연산을 적용하고, 메인 프로세스 네트워크 브로커의 요청 시작과 중단 키 정규화를 일치시켰습니다.
- **이중언어 문서 1:1 동등성 완성**: `AddonManifest.v1` 계약 명세 및 핵심 검증 테스트 매트릭스의 한국어 문서를 추가하고 영·한 문서 목차를 상호 동기화했습니다.

## 버그 수정

- **네트워크 중단 및 저장소 경합 수정**: 긴 요청 ID의 `abortRequest` 키 정규화 불일치 문제를 해결하고, 만료 키 정리와 동시 쓰기(`set`/`setMany`) 간의 디스크 저장 순서 역전을 방지했습니다.
- **권한 및 엔트리 검증 일관성 수정**: 파일 잠금 유틸리티의 `0700` 디렉터리 생성 권한을 일관 적용하고, 코어 매니페스트 검증기와 `@extenra/sdk` 패키징 CLI 간의 엔트리 경로 규칙을 일치시켰습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.5...v3.9.6
