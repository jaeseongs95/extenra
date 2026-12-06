# Extenra v3.10.2 (2026-12-06)

Security and reliability release delivering transactional loopback port-lease cleanup, strict main-process and SDK directory path confinement, and a unified ES2023+ static verification architecture across Acorn AST and zero-dependency fallback modes in `@extenra/sdk`.

## Highlights

- **Transactional Loopback Port-Lease Cleanup**: Loopback port release and reconciliation operations now treat stale lease-file removal as part of the atomic persistence transaction, rolling back public allocations, previously removed lease files, and in-memory leases on storage errors, and blocking post-dispose bulk releases fail-closed.
- **Strict Directory Path Confinement**: Strengthened main-process addon administration and `@extenra/sdk` CLI entry points to enforce pre-resolution path validation, ancestor symlink/junction rejection, and no-follow inspection before filesystem lookups or trust approval.
- **Unified `@extenra/sdk` Static Verification Architecture**: Replaced the legacy flat-token fallback analyzer with a bundled zero-dependency ES2023+ recursive-descent ESTree parser feeding the exact same fixed-point semantic analyzer as Acorn AST mode, delivering 1:1 mode parity and zero false positives on modern class syntax and minified production bundles.

## Security

- **Main-Process & SDK Path Confinement**: Main-process addon directory checks and SDK CLI commands reject network/UNC paths, Windows reserved device names, and symlink/junction ancestors prior to filesystem resolution, eliminating pre-check races and inconsistent broken-link diagnostics.
- **Atomic Lease State Integrity**: Storage read, directory inspection, or unlink failures during stale lease-file cleanup abort fail-closed and restore both disk files and in-memory allocator state so lease files never drift out of sync with active allocations.
- **Unified Static Analysis Consistency (`@extenra/sdk`)**: Both Acorn and zero-dependency fallback modes now share one converged fixed-point scope and abstract-value analyzer covering modern ES2022+ class constructs, structured data bindings, built-in string/array evaluation, and dangerous runtime API checks without mode divergence.
- **Security Policy**: Supported security updates apply to the `3.10.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.10.2/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.10.2/SECURITY.ko.md)).

## Fixed

- **Transactional Stale Lease Rollback & Post-Dispose Guard**: Propagated stale lease-file sweep errors into the snapshot compensation path so failed releases restore all persisted files and in-memory leases cleanly, and enforced fail-closed post-dispose rejection on bulk plugin lease releases.
- **Consistent Directory & Symlink Validation**: Unified regular-directory confinement checks in main-process addon management and removed pre-resolution existence checks in the `@extenra/sdk` CLI so invalid paths and dangling links fail closed consistently.
- **Zero-Dependency Parser Parity & Modern Bundle Compatibility**: Eliminated false positives on modern class syntax and minified bundles in fallback mode while unifying static verification semantics across Acorn and fallback modes.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.10.1...v3.10.2

---

# Extenra v3.10.2 (한국어)

배포일: 2026-12-06

루프백 포트 임대 파일 정리의 트랜잭션 보상 롤백, 메인 프로세스 및 `@extenra/sdk` CLI의 사전 경로 격리 강화, 그리고 Acorn AST와 무의존성 폴백 모드가 단일 ESTree 의미 분석기를 공유하는 `@extenra/sdk` 정적 검증 아키텍처 통합을 담은 보안·안정성 릴리즈입니다.

## 핵심 변경사항

- **루프백 포트 임대 파일 트랜잭션 정리**: 포트 해제 및 재조정 과정의 오래된 임대 파일 삭제를 원자적 영속화 트랜잭션에 통합하여, 스토리지 오류 발생 시 공개 할당 파일·선행 삭제 임대 파일·인메모리 상태를 함께 복원하고 폐기 이후 일괄 해제 호출을 fail-closed로 차단합니다.
- **엄격한 디렉터리 경로 경계 격리**: 메인 프로세스 애드온 관리 서비스와 `@extenra/sdk` CLI 진입점에서 파일시스템 조회 및 신뢰 승인 이전에 비안전 경로·상위 심볼릭 링크/정션·비정규 항목을 일관되게 선차단합니다.
- **단일 `@extenra/sdk` 정적 검증 아키텍처 통합**: 기존 평면 토큰 휴리스틱 폴백을 내장 무의존성 ES2023+ 재귀 하강 ESTree 파서로 대체하여 Acorn 모드와 정확히 동일한 고정점 의미 분석기를 실행하도록 통합함으로써, 양 모드 1:1 동등성과 모던 클래스·축소 프로덕션 번들 오탐 0건을 달성했습니다.

## 보안 강화

- **메인 프로세스 및 SDK 경로 격리 강화**: 애드온 디렉터리 검증과 SDK CLI 명령이 파일시스템 해석 전에 네트워크/UNC 경로, Windows 예약 장치명, 심볼릭 링크/정션 조상을 차단하며, 사전 존재 확인 경합과 깨진 링크 오분류를 제거했습니다.
- **포트 임대 상태 원자성 보장**: 오래된 임대 파일 정리 중 읽기·조회·삭제 오류가 발생하면 즉시 fail-closed로 중단하고 디스크 파일과 인메모리 할당 상태를 원복하여 잔류 임대 파일 불일치를 방지합니다.
- **정적 검증 일관성 통합 (`@extenra/sdk`)**: Acorn 모드와 무의존성 폴백 모드가 하나의 고정점 스코프·추상 값 분석기를 공유하여 모던 ES2022+ 클래스 구문, 구조화 바인딩, 내장 문자열/배열 평가 및 위험 API 검사를 모드 차이 없이 일관되게 수행합니다.
- **보안 정책**: `3.10.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.10.2/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.10.2/SECURITY.ko.md)).

## 버그 수정

- **오래된 임대 파일 정리 보상 롤백 및 폐기 후 차단**: 임대 파일 정리 실패를 영속화 보상 경로로 전파해 모든 파일과 인메모리 상태를 일관되게 복원하도록 수정하고, 폐기 이후 일괄 임대 해제 호출에 fail-closed 가드를 추가했습니다.
- **디렉터리 및 심볼릭 링크 검증 일원화**: 메인 프로세스 애드온 관리의 정규 디렉터리 경계 검사를 보강하고 `@extenra/sdk` CLI의 선행 존재 확인 호출을 제거해 비안전 경로와 깨진 링크가 일관되게 거부되도록 개선했습니다.
- **무의존성 폴백 파서 정합성 및 모던 번들 호환성 개선**: 폴백 모드의 모던 클래스 구문 및 축소 번들 오탐을 제거하고 Acorn 모드와 폴백 모드 간 정적 검증 판정을 1:1로 일치시켰습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.10.1...v3.10.2
