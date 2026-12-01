# Extenra v3.7.3 (2026-12-01)

Reliability and concurrency-hardening patch release introducing cross-process per-plugin synchronization locking, atomic host runtime rollback protection, and consistent initial plugin data preservation across update fallback paths.

## Highlights

- **Cross-Process Per-Plugin Synchronization Lock**: Serializes concurrent plugin installs and updates across Desktop UI, background scheduler, and CLI operations while protecting live process staging directories and user `data/`.
- **Atomic Host Runtime Staging & Rollback**: Stages runtime upgrades safely alongside a reversible backup swap and guarantees temporary directory cleanup even on interrupted upgrades.
- **Initial Plugin Data Parity**: Copies bundled `data/` defaults on fresh installations under Windows fallback mode while continuing to preserve existing user `data/` on upgrades.

## Security & Reliability

- **Process-Aware Sync Locking & Safe Orphan Cleanup**: Added cross-process exclusive per-plugin synchronization locks with live-process PID and staleness checks, ensuring orphaned temporary directories are only swept when no active process owns them and concurrent update attempts receive clear lock-contention feedback.
- **Atomic Host Self-Update Recovery**: Preserved existing staged host runtimes behind a reversible backup swap rather than deleting prior files beforehand, and guaranteed cleanup of staging artifacts across validation and error paths.

## Fixed

- **Fallback Initial Data Copy Parity**: Ensured the Windows locked-directory fallback path copies initial `data/` defaults when no target `data/` directory exists yet, matching atomic-swap behavior while preserving existing user data on updates.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.7.2...v3.7.3

---

# Extenra v3.7.3 (한국어)

배포일: 2026-12-01

프로세스 간 플러그인 동기화 잠금, 호스트 런타임 원자적 백업·롤백 보호, 그리고 Windows 잠금 폴백 경로에서의 초기 플러그인 `data/` 복사 정합성을 강화한 안정성·신뢰성 패치 릴리즈입니다.

## 핵심 변경사항

- **프로세스 간 플러그인 단위 동기화 잠금**: 데스크톱 관리 화면, 백그라운드 스케줄러, CLI 간의 동시 설치·업데이트를 직렬화하고 실행 중인 프로세스의 임시 스테이징 폴더와 사용자 `data/`를 보호합니다.
- **호스트 런타임 원자적 스테이징·롤백**: 기존 런타임을 미리 삭제하지 않고 백업 교체 후 실패 시 원상 복구하며, 중단·오류 시에도 임시 스테이징 디렉터리를 확실히 정리합니다.
- **초기 플러그인 데이터 복사 일관성 확보**: Windows 파일 잠금 폴백 동작 시 기존 `data/`가 없는 신규 설치라면 기본 `data/`를 함께 복사하고, 기존 `data/`가 있으면 사용자 데이터를 보존합니다.

## 보안 및 안정성 강화

- **프로세스 인식 동기화 잠금 및 안전한 잔여 폴더 정리**: 활성 PID 생존 및 만료 검사를 결합한 프로세스 간 배타적 플러그인 잠금을 도입해, 다른 활성 작업의 스테이징·백업 폴더를 건드리지 않으면서 고아 임시 폴더만 안전하게 정리하고 경합 시 명확한 안내를 반환합니다.
- **호스트 자체 업데이트 원자적 복구**: 기존 런타임 폴더를 삭제하기 전에 백업 교체를 먼저 수행하고 검증 실패·오류 경로에서도 스테이징 임시 디렉터리가 누수되지 않도록 보강했습니다.

## 수정 사항

- **폴백 경로 초기 `data/` 복사 누락 수정**: 대상 플러그인 폴더에 `data/`가 아직 존재하지 않는 경우 인플레이스 폴백에서도 기본 `data/`가 복사되도록 원자적 교체 경로와 동작을 일치시켰습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.7.2...v3.7.3
