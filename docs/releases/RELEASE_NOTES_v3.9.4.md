# Extenra v3.9.4 (2026-12-02)

Patch release extending full-chain filesystem and isolated-world boundary hardening across main-process services, enforcing atomic persistence rollback across all port lease mutations, completing `@extenra/sdk` static verification parity, and fixing test-harness port metadata propagation.

## Highlights

- **Comprehensive Main-Process & Updater Confinement**: Extended pre-syscall platform path validation, ancestor directory link checks, no-follow `lstat` enforcement, and private directory permissions (`0700`) across host CLI execution, update survival handoff hooks, host self-updates, settings file watchers, and unified manifest loading.
- **Port Allocator & Isolated-World Request Integrity**: Guaranteed atomic disk rollback on failures across all port release and reconciliation operations, and hardened isolated-world network request initialization with own-property descriptors.
- **SDK Static Verification & Test Harness Alignment**: Expanded Acorn AST and zero-dependency fallback scanner parity for reassigned identifiers and default-parameter/nested destructuring patterns, and aligned SDK test-host port allocation metadata with its TypeScript contract.

## Security

- **Zero-Follow Symlink & Platform Path Confinement**: Enforced full ancestor directory link checks, `lstat`-based no-follow verification, and private directory mode (`0700`) defaults across atomic writes, settings directory watchers, host self-updates, remote bundle CLI execution, update-survival handoff scripts, and CLI manifest scanning.
- **Isolated-World Request Option Hardening**: Eliminated prototype-chain lookups and writable property assignments when cloning network request options inside the shared isolated world.
- **Security Policy**: Supported security updates apply to the `3.9.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.4/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.4/SECURITY.ko.md)).

## Fixed

- **Port Lease Rollback Consistency**: Rolled back in-memory port leases and rotation cooldown state across single-target release, plugin-wide release, and active-addon reconciliation whenever persistence fails.
- **SDK Scanner & Test Harness Metadata**: Preserved variable reassignment string folding in the fallback scanner, detected nested and default-parameter reflection destructuring consistently across Acorn and fallback modes, and honored `preferredPort`, `fallbackUsed`, and `leaseId` fields in SDK test-host `initialPortAllocations`.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.3...v3.9.4

---

# Extenra v3.9.4 (한국어)

배포일: 2026-12-02

메인 프로세스 서비스 전반의 전체 상위 경로·심볼릭 링크 무추적(no-follow) 검증과 격리 월드 요청 안전성을 확대하고, 모든 포트 임대 변경 경로의 영속화 실패 롤백, `@extenra/sdk` 정적 스캐너 일관성 및 테스트 하네스 포트 메타데이터 계약 일치를 완성한 패치 릴리즈입니다.

## 핵심 변경사항

- **메인 프로세스 및 업데이터 경로 격리 확대**: 호스트 CLI 실행, 업데이트 생존 핸드오프 훅, 호스트 자가 업데이트, 설정 디렉터리 감시자 및 CLI 매니페스트 로더 전반에 플랫폼 경로·전체 조상 링크·무추적 `lstat` 검증과 기본 비공개 디렉터리 권한(`0700`)을 적용했습니다.
- **포트 할당기 및 격리 월드 요청 무결성 강화**: 모든 포트 해제 및 애드온 조정 경로에서 디스크 영속화 실패 시 메모리 상태를 즉시 롤백하도록 보강하고, 공유 격리 월드의 네트워크 요청 옵션 복제 경로를 Own 속성 기반으로 하드닝했습니다.
- **SDK 정적 검사 일관성 및 테스트 하네스 정렬**: Acorn AST와 무의존성 폴백 스캐너 간 변수 재할당 폴딩 및 기본 매개변수·중첩 구조분해 판별을 일치시키고, SDK 테스트 호스트가 선언된 포트 할당 선택 필드를 모두 반영하도록 수정했습니다.

## 보안 강화

- **무추적 경로 및 플랫폼 경로 격리 확대**: 원자적 파일 기록, 설정 디렉터리 감시자, 호스트 자가 업데이트, 원격 번들 CLI 실행, 업데이트 생존 핸드오프 및 CLI 매니페스트 로더에서 모든 시스템 호출 전에 조상 디렉터리 링크·플랫폼 경로 검증과 `0700` 디렉터리 권한을 강제합니다.
- **격리 월드 네트워크 요청 옵션 보호**: 공유 격리 월드에서 네트워크 요청 옵션을 복제할 때 프로토타입 체인 조회 및 일반 속성 대입을 제거해 Own 데이터 속성만 안전하게 전달합니다.
- **보안 정책**: `3.9.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.4/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.4/SECURITY.ko.md)).

## 버그 수정

- **포트 임대 롤백 일관성 수정**: 단일 포트 해제, 플러그인 전체 포트 해제 및 활성 애드온 조정 중 디스크 기록에 실패하면 인메모리 임대와 재할당 쿨다운 상태를 모두 원래대로 복구하도록 수정했습니다.
- **SDK 스캐너 및 테스트 하네스 계약 수정**: 폴백 렉서에서 변수 재할당 정적 문자열 폴딩을 지원하고, Acorn/폴백 양쪽에서 기본 매개변수 및 중첩 리플렉션 구조분해를 일관되게 판별하며, SDK 테스트 호스트의 `initialPortAllocations`에서 `preferredPort`·`fallbackUsed`·`leaseId` 선택 필드를 반영하도록 수정했습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.3...v3.9.4
