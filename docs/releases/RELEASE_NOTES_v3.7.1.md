# Extenra v3.7.1 (2026-12-01)

Maintenance release hardening plugin directory synchronization and host runtime staging against transient Windows file-system locks (`ENOTEMPTY`, `EBUSY`, `EPERM`, `EACCES`) during in-app updates.

## Fixed

- **Crash-Resilient Atomic Directory Swap for Plugin Installs & Updates**: Replaced destructive in-place deletion before copying with sibling staging (`data/` preserved) followed by retryable atomic directory swaps and automatic rollback on failure.
- **Transient Windows File-Lock Recovery**: Added bounded retries for transient lock errors (`ENOTEMPTY`, `EBUSY`, `EPERM`, `EACCES`), bottom-up recursive directory pruning fallback when watcher or scanner handles briefly pin subdirectories (such as `.github/`), automatic clearing of read-only file attributes on regular files prior to unlink/overwrite, and a copy-first, prune-stale-second fallback if a directory handle blocks top-level rename.
- **Backup Manifest Neutralization & Symlink/Junction Safety**: Added stale temporary directory sweeping, backup manifest cleanup if deferred directory removal fails after a committed swap, and strict symlink/junction checks across all cleanup and fallback paths.
- **Host Self-Updater Retry Cleanup**: Extended retryable directory removal and rename helpers to host runtime staging and rollback paths.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.7.0...v3.7.1

---

# Extenra v3.7.1 (한국어)

배포일: 2026-12-01

앱 내 플러그인 자동 업데이트 및 호스트 스테이징 과정에서 일시적인 Windows 파일 시스템 잠금(`ENOTEMPTY`, `EBUSY`, `EPERM`, `EACCES`)으로 인해 발생하던 실패를 해결한 안정화 패치 릴리즈입니다.

## 수정 사항

- **원자적 플러그인 디렉터리 교체 및 롤백**: 기존 플러그인 폴더를 먼저 삭제한 뒤 복사하던 방식 대신, 사용자 `data/`를 보존한 형제 스테이징 폴더를 완성한 뒤 재시도 가능한 원자적 디렉터리 교체 및 실패 시 자동 롤백으로 전환했습니다.
- **Windows 일시적 파일 잠금 복구**: 디렉터리 감시기나 백신 스캔 등으로 하위 폴더(예: `.github/`)가 일시적으로 잠길 때 `ENOTEMPTY`/`EBUSY`/`EPERM`/`EACCES` 재시도, 상향식(bottom-up) 재귀 삭제 폴백, 일반 파일의 읽기 전용(`0o444`) 속성 해제 후 덮어쓰기/삭제를 적용했습니다. 최상위 폴더 이름 변경이 잠금으로 차단될 경우 새 파일 우선 복사 후 잔여 항목 정리(`copy-first, prune-stale-second`) 폴백으로 안전하게 전환됩니다.
- **백업 매니페스트 무효화 및 심볼릭 링크·정션 보호**: 이전 미완료 임시 폴더 정리, 교체 완료 후 백업 정리 지연 시 백업 내부 매니페스트 비활성화, 그리고 모든 정리·폴백 경로에서의 심볼릭 링크/NTFS 정션 비추적 검증을 유지합니다.
- **호스트 자체 업데이터 정리·교체 재시도 적용**: 호스트 런타임 스테이징 및 롤백 경로에도 동일한 재시도 기반 제거·이름 변경 헬퍼를 적용했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.7.0...v3.7.1
