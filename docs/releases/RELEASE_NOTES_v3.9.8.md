# Extenra v3.9.8 (2026-12-06)

Patch release strengthening persistence rollback integrity and coordinated lifecycle disposal in the main-process runtime, expanding lexical-scope static analysis parity and performance in `@extenra/sdk`, and hardening end-to-end synchronization and test isolation with verified zero temporary file residue after unit tests.

## Security

- **Main-Process Persistence Integrity**: Distinguished confirmed file absence from transient storage read errors during loopback port persistence so existing allocation files remain preserved and in-memory leases stay consistent across all failure paths.
- **Expanded Static Analysis Isolation & Mode Parity (`@extenra/sdk`)**: Broadened lexical scope isolation, binding analysis, and parity between Acorn AST and zero-dependency fallback verification modes in `@extenra/sdk`, while preserving zero false positives on minified addon bundles.
- **Security Policy**: Supported security updates apply to the `3.9.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.8/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.8/SECURITY.ko.md)).

## Highlights

- **Coordinated Update Lifecycle & Allocator Disposal**: Ensured scheduled background update tasks settle cleanly and post-dispose writes are blocked before shutdown completes, while preventing delayed allocator cleanup from recreating already-removed data directories.
- **Faster Fallback Static Verification**: Indexed delimiter matching in `@extenra/sdk` fallback verification to reduce scan latency on large minified addon bundles by over an order of magnitude.
- **Deterministic E2E & Zero Unit-Test Temporary Residue**: Replaced fixed sleeps with condition-driven readiness checks in desktop and remote-web E2E harnesses, reset E2E session localStorage before navigation, and verified zero temporary artifact residue in isolated test runs.

## Fixed

- **Storage Rollback Safety**: Prevented transient read faults during pre-write snapshots from removing existing loopback port allocation records on rollback.
- **Lifecycle Shutdown Races**: Prevented in-flight update scheduler ticks or deferred port-allocator cleanup from writing state files after disposal.
- **Desktop Settings Remote Rebuild Action**: Recognized the `extenra` CLI alias on `PATH` alongside `addon-host`, kept the in-app Remote Web rebuild button visible with explicit disabled guidance when the recorded CLI path is missing or moved, and highlighted the fallback copy action.
- **E2E Timing & Test Isolation**: Stabilized desktop isolated-runtime Escape handling, remote-web gesture verification, and temporary file/lock confinement across unit and E2E suites, and synchronized remaining test path comments and release note accuracy.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.7...v3.9.8

---

# Extenra v3.9.8 (한국어)

배포일: 2026-12-06

메인 프로세스 런타임의 영속화 롤백 정합성과 비동기 수명 종료 동기화를 강화하고, `@extenra/sdk` 정적 검증의 어휘 스코프 일관성 및 폴백 성능을 고도화했으며, 조건 기반 E2E 동기화와 단위 테스트 실행 후 임시 산출물 잔류 0건을 달성한 패치 릴리즈입니다.

## 보안 강화

- **메인 프로세스 영속화 정합성 강화**: 루프백 포트 영속화 과정에서 확인된 파일 부재와 일시적 저장소 읽기 오류를 명확히 구분하여, 어떤 실패 경로에서도 기존 할당 파일이 보존되고 메모리 상태와 디스크가 일관되게 유지되도록 강화했습니다.
- **어휘 스코프 정적 분석 및 모드 일관성 확장 (`@extenra/sdk`)**: `@extenra/sdk`의 Acorn AST와 무의존성 폴백 검증 모드 전반에서 어휘 스코프 격리와 바인딩 분석 일관성을 확장하면서도 축소 애드온 번들 오탐 0건을 유지했습니다.
- **보안 정책**: `3.9.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.8/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.8/SECURITY.ko.md)).

## 핵심 변경사항

- **업데이트 매니저 및 포트 할당기 폐기 동기화**: 종료 시 진행 중인 백그라운드 업데이트 스케줄러 작업이 안전하게 정리되고 폐기 이후 디스크 쓰기가 차단되도록 보강했으며, 지연된 할당기 정리 작업이 이미 삭제된 데이터 디렉터리를 재생성하지 않도록 개선했습니다.
- **폴백 정적 검증 성능 가속**: `@extenra/sdk` 폴백 분석기에 괄호 사전 인덱싱을 도입하여 대규모 축소 애드온 번들의 스캔 소요 시간을 대폭 단축했습니다.
- **결정적 E2E 동기화 및 단위 테스트 잔류 0건 달성**: 데스크톱 및 원격 웹 E2E 테스트의 고정 대기를 조건 기반 준비 확인으로 전환하고 내비게이션 전 E2E 세션 `localStorage`를 초기화했으며, 격리 임시 디렉터리 기준 테스트 실행 후 잔류물 0건을 실측 확인했습니다.

## 버그 수정

- **저장소 롤백 안전성 수정**: 사전 스냅샷 읽기 중 일시적 오류가 발생했을 때 보상 롤백이 기존 루프백 포트 할당 파일을 삭제하지 않도록 수정했습니다.
- **종료 수명 경합 수정**: 폐기 직후 진행 중이던 업데이트 스케줄러 작업이나 지연된 포트 할당기 정리가 상태 파일을 다시 기록하던 문제를 수정했습니다.
- **데스크톱 설정 원격 번들 재빌드 버튼 개선**: `PATH`에서 `addon-host` 외에 `extenra` CLI 별칭도 자동 인식하도록 보강하고, 기록된 CLI 경로가 이동·삭제된 경우 재빌드 버튼이 조용히 사라지지 않고 비활성 상태와 복구 안내(`--upgrade`) 및 강조된 대체 명령 복사 버튼을 표시하도록 개선했습니다.
- **E2E 타이밍 및 테스트 격리 수정**: 데스크톱 격리 런타임의 Escape 처리, 원격 웹 사용자 제스처 검증, 단위 테스트 임시 파일·잠금 경로 격리를 안정화하고 테스트 경로 주석 및 릴리즈 노트 문구를 실제 구현과 일치시켰습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.7...v3.9.8
