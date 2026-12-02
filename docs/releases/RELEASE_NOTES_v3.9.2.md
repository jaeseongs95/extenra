# Extenra v3.9.2 (2026-12-02)

Patch release strengthening host loopback port allocation integrity, Remote Web bridge port resolution, filesystem path confinement, isolated-world promise safety, thin loader shim compaction, and `@extenra/sdk` static verification parity.

## Highlights

- **Remote Web Port Resolution & Delegation Guards**: Wired missing loopback port lookup and listing delegations through the Remote Web bootstrap port wrapper while enforcing delegation guards on dynamic external bindings.
- **Full-Chain Filesystem & Path Validation**: Expanded platform path validation across host metadata, settings/config bridges, lock helpers, manifest loading, and installer staging directories with atomic private directory permissions (`0700`).
- **Port Allocator Integrity & Concurrency Safety**: Enforced on-disk SHA-256 verification during trusted plugin reconciliation, strict plugin identifier validation, release cooldown enforcement across re-allocations, disposal race protection, and fail-closed state rollback on disk persistence failure.
- **SDK Static Verification & Type Definitions**: Achieved parity between Acorn AST analysis and the zero-dependency fallback lexer across constant string folding, tagged templates, chained function bindings, and reflective descriptor access, and added port allocation typing to `TestHostOptions`.

## Security

- **Isolated-World Prototype Immunity**: Hardened returned port allocation descriptors against prototype-chain tampering and getter hijacking prior to freezing.
- **Zero-Follow Symlink & Platform Path Confinement**: Blocked drive-relative paths, normalized network share roots, Windows reserved device names, and arbitrary-depth directory links before filesystem syscalls across main-process services.
- **Updated Security Policy**: Updated [SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.2/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.2/SECURITY.ko.md) supported versions to the `3.9.x` release line.

## Fixed

- **Remote Web Loopback Port Calls**: Resolved port lookup and listing delegation gaps during Remote Web bootstrap sessions.
- **Long Windows Path Loader Shims**: Compacted generated loader shims by deriving default sibling paths from `settingsDataDir`, keeping thin entry shims strictly under 4096 bytes even for extended 150–180+ character Windows data directories.
- **Allocator State & Cross-Channel Redirect Isolation**: Prevented cross-channel HTTP/HTTPS redirects into host-managed loopback leases, eliminated allocation resurrection across concurrent disposal, and rolled back in-memory leases if persistence fails.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.1...v3.9.2

---

# Extenra v3.9.2 (한국어)

배포일: 2026-12-02

호스트 루프백 포트 할당 계층의 무결성, 원격 웹(Remote Web) 포트 조회 위임, 파일시스템 경로 격리, 격리 월드(Isolated World) 프로토타입 안전성, 긴 Windows 경로용 로더 심 경량화 및 `@extenra/sdk` 정적 검사 일관성을 강화한 패치 릴리즈입니다.

## 핵심 변경사항

- **원격 웹 포트 조회 연결 및 외부 위임 차단**: 원격 웹 부트스트랩 포트 어댑터의 포트 조회·목록 위임 경로를 연결하고 동적 외부 바인딩의 무단 위임을 차단했습니다.
- **전체 상위 경로 및 플랫폼 파일 경로 격리**: 호스트 CLI 메타데이터, 설정·구성 브리지, 파일 잠금 유틸리티, 매니페스트 로더 및 GitHub 설치 경로 전반에 전체 조상 경로 무결성 검증과 비공개 디렉터리 권한(`0700`)을 적용했습니다.
- **포트 할당기 무결성 및 동시성 안전성 강화**: 신뢰 애드온 조정 시 디스크 스크립트/번들 SHA-256 검증, 플러그인 식별자 검증, 해제 후 재할당 쿨다운 우회 방지, 종료 중 경합 차단 및 디스크 기록 실패 시 메모리 상태 롤백을 구현했습니다.
- **SDK 정적 검사 일관성 및 타입 보강**: Acorn AST 분석기와 무의존성 폴백 렉서 간의 상수 문자열 폴딩, 태그드 템플릿, 다중 체이닝 바인딩 및 리플렉션/디스크립터 검사 일관성을 맞추고 `TestHostOptions`에 포트 할당 타입을 추가했습니다.

## 보안 강화

- **격리 월드 프로토타입 변조 방어**: 렌더러 포트 API 반환 객체를 동결하기 전에 안전한 Own 속성 복제 및 프로토타입 오염 차단을 적용했습니다.
- **무추적(No-Follow) 경로 및 플랫폼 경로 격리**: 드라이브 상대 경로, 정규화된 네트워크 공유 경로, Windows 예약 장치 이름 및 임의 깊이의 디렉터리 링크를 파일시스템 호출 전에 차단합니다.
- **보안 정책 지원 버전 현행화**: [SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.2/SECURITY.md) 및 [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.2/SECURITY.ko.md)의 보안 지원 버전 기준을 `3.9.x` 라인으로 현행화했습니다.

## 버그 수정

- **원격 웹 루프백 포트 조회 누락 수정**: 원격 웹 부트스트랩 세션에서 `ctx.net` 포트 조회·목록 호출이 정상 위임되도록 수정했습니다.
- **긴 Windows 경로 로더 심 크기 초과 수정**: `settingsDataDir` 기준 기본 형제 경로를 런타임에서 도출해 150~180자 이상의 긴 Windows 데이터 경로에서도 얇은 로더 심이 항상 4096바이트 미만으로 유지되도록 개선했습니다.
- **할당기 경합·롤백 및 교차 채널 리다이렉트 차단**: HTTPS 요청이 리다이렉트를 통해 호스트 루프백 임대로 전환되는 것을 차단하고, 종료 경합 및 영속화 실패 시 상태 불일치를 방지했습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.1...v3.9.2
