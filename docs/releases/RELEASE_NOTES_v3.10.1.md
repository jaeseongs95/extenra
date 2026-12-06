# Extenra v3.10.1 (2026-12-06)

Patch release isolating in-place plugin update staging outside the watched `plugins/` directory to prevent unintended `config.json` auto-disablement, and correcting disabled-plugin status labels and `AddonManifest.v3` configuration bridge badges in Addon Manager.

## Highlights

- **Isolated Plugin Update Staging**: In-place plugin updates now prepare staged and backup directories in a dedicated same-volume workspace outside `plugins/` before atomic directory replacement, preventing host plugin watchers from scanning temporary directories and marking updated plugins disabled in `config.json`.
- **Accurate Disabled Status & v3 Bridge Metadata**: Addon Manager now maps `SKIPPED_DISABLED` alongside `DISABLED_IN_CONFIG` so disabled Remote-Web-capable addons display an accurate `config.json` disabled message instead of a false unsupported notice, surfaces explicit `config.json` guidance on the Desktop disabled badge, and preserves `AddonManifest.v3` `permissions.configBridge` badge detection while disabled.

## Security

- **Hardened External Staging Workspace**: Enforces strict regular-directory, symlink/junction, ancestor-confinement, `0700` mode, cross-device mountpoint, and shared-temp-root guards on the update staging workspace, releasing synchronization locks cleanly on validation errors.
- **Security Policy**: Supported security updates apply to the `3.10.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.10.1/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.10.1/SECURITY.ko.md)).

## Fixed

- **Prevented Auto-Disablement During In-Place Plugin Updates**: Isolated `.extenra-stage.*` and `.extenra-bak.*` directories outside `plugins/` during preparation, atomic swap, and cleanup, sweeping stale temporary directories across both locations and tidying empty workspace directories automatically.
- **Disabled Plugin Remote Web & Desktop Status Labels**: Mapped `SKIPPED_DISABLED` to the `config.json` disabled label in Remote Web eligibility hints and added `config.json` disabled guidance and tooltip context to the Desktop disabled status badge.
- **Disabled `AddonManifest.v3` Configuration Bridge Badge**: Resolved configuration bridge metadata through unified v2/v3 capability detection (`permissions.configBridge` and `configBridge`) when evaluating inactive or disabled addons.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.10.0...v3.10.1

---

# Extenra v3.10.1 (한국어)

배포일: 2026-12-06

플러그인 인플레이스 업데이트 시 임시 스테이징·백업 디렉터리를 `plugins/` 감시 경로 외부로 격리해 `config.json`에서 플러그인이 자동 비활성화되는 현상을 방지하고, 애드온 관리 화면의 비활성 사유 표시 및 `AddonManifest.v3` 구성 브리지 배지 폴백을 바로잡은 패치 릴리즈입니다.

## 핵심 변경사항

- **플러그인 업데이트 스테이징 경로 격리**: 인플레이스 업데이트 시 스테이징·백업 디렉터리를 `plugins/` 외부의 동일 볼륨 전용 작업 공간에서 준비한 뒤 원자적으로 교체하도록 변경하여, 호스트 플러그인 감시기가 임시 폴더를 중복 플러그인으로 인식해 `config.json`에 비활성(`enabled: false`)으로 기록하던 문제를 해소했습니다.
- **비활성 플러그인 안내 문구 및 v3 브리지 배지 정합성 보정**: 비활성(`SKIPPED_DISABLED` / `DISABLED_IN_CONFIG`) 상태인 원격 웹 지원 애드온이 원격 웹 미지원으로 잘못 표시되지 않도록 `config.json` 비활성화 사유로 정확히 매핑하고, 데스크톱 비활성 배지 안내 및 비활성 상태의 `AddonManifest.v3` `permissions.configBridge` 배지 감지를 보완했습니다.

## 보안 강화

- **외부 스테이징 작업 공간 경계 검증**: 업데이트 작업 디렉터리에 대해 정규 디렉터리·심볼릭 링크/정션·상위 조상 경로·`0700` 권한·교차 볼륨 마운트 및 공용 임시 루트 검증을 수행하고, 검증 실패 시 동기화 잠금을 즉시 해제합니다.
- **보안 정책**: `3.10.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.10.1/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.10.1/SECURITY.ko.md)).

## 버그 수정

- **인플레이스 업데이트 중 플러그인 자동 비활성화 방지**: 준비·원자적 교체·정리 전 과정에서 `.extenra-stage.*` 및 `.extenra-bak.*` 폴더가 `plugins/` 내부에 노출되지 않도록 격리하고, 레거시 경로와 외부 작업 공간 양쪽의 비정상 종료 잔류 임시 폴더 정리 및 빈 작업 폴더 자동 회수를 적용했습니다.
- **비활성 애드온의 원격 웹·데스크톱 상태 안내 보정**: 원격 웹 표시 힌트에서 `SKIPPED_DISABLED` 사유를 `config.json` 비활성화 안내로 매핑하고, 데스크톱 비활성 상태 배지에 `config.json` 비활성화 표시와 복구 안내 툴팁을 추가했습니다.
- **비활성 상태 `AddonManifest.v3` 구성 브리지 배지 누락 수정**: 비활성·미실행 애드온의 원시 매니페스트 폴백 시 `permissions.configBridge`와 최상위 `configBridge`를 통합 검사해 브리지 배지와 오프라인 브리지 판정이 일관되게 동작하도록 수정했습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.10.0...v3.10.1
