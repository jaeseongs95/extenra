# Extenra v3.8.1 (2026-12-02)

Maintenance patch release fixing stale host restart banners in the Desktop Addon Manager after an update has already been activated or applied via the CLI.

## Highlights

- **Automatic Stale Restart-Banner Cleanup**: Automatically clears persisted pending host-restart banners when the host restarts into the staged build or upgrades past the staged version via CLI.
- **Background Auto-Update Unblocking**: Prevents leftover pending-restart entries from blocking subsequent background host update checks.

## Fixed

- **Stale Pending Host Restart Status**: Added startup and update-check reconciliation so a previously staged host update entry (and stale `updateAvailable` flag) is automatically cleared once the running version or build digest reflects activation or a newer CLI upgrade, while still preserving intentional same-version in-session prompts until restart.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.8.0...v3.8.1

---

# Extenra v3.8.1 (한국어)

배포일: 2026-12-02

이미 새 버전이 활성화되었거나 CLI 업그레이드를 완료한 뒤에도 데스크톱 애드온 관리 화면에 이전 버전의 재시작 안내 배너가 남아 있던 문제를 해결한 유지보수 패치 릴리즈입니다.

## 핵심 변경사항

- **만료된 재시작 대기 배너 자동 정리**: 스테이징된 빌드로 앱이 재시작되었거나 CLI를 통해 더 최신 버전으로 업그레이드된 경우 저장된 재시작 대기 상태를 자동으로 해제합니다.
- **백그라운드 호스트 업데이트 확인 차단 해소**: 오래된 재시작 대기 기록 때문에 이후 자동 업데이트 확인이나 적용이 건너뛰어지던 문제를 함께 수정했습니다.

## 버그 수정

- **호스트 업데이트 완료 후 잔류 배너 표시 수정**: 부팅 및 업데이트 확인 시 실행 중인 버전과 빌드 식별자를 비교해 이미 반영되었거나 더 높은 버전으로 업그레이드된 대기 기록과 오래된 업데이트 가능 플래그를 자동으로 정리합니다. 재시작 전 동일 세션 내 안내 및 수동 다운그레이드 대기 표시는 그대로 유지됩니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.8.0...v3.8.1
