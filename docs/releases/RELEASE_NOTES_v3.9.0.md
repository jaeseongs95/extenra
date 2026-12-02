# Extenra v3.9.0 (2026-12-02)

Feature and security release introducing a host-owned **Dynamic Loopback Port Allocation Layer & API** across Main Process, Renderer `ctx.net`, Preload, Remote Host Bridge, and `@extenra/sdk`, allowing trusted plugins and local companion services to negotiate conflict-free `127.0.0.1` ports without fixed-port collisions or static allowlist bypasses.

## Highlights

- **Host-Owned Loopback Port Allocation Layer**: Added centralized loopback port probing, reservation, rotation, and cleanup in the Main Process, automatically falling back to OS-assigned ephemeral ports (`127.0.0.1`) whenever a profile's preferred named target port is occupied or restricted.
- **Renderer, Main Hook & Remote Bridge APIs**: Added `ctx.net.resolvePort()`, `ctx.net.allocatePort()`, `ctx.net.releasePort()`, and `ctx.net.listPorts()` on `AddonContextV3`, paired with Main Hook `broker.ports` (`allocate`, `resolve`, `release`, `list`) and authenticated read-only Remote Web port resolution.
- **Per-Lease Authentication & Outbound Header Injection**: Bound each allocated target port to an ephemeral per-lease token confined exclusively to the Main Process broker and per-plugin lease store (`0600`), automatically injected on outbound `localLoopback` requests.
- **SDK & Test Parity**: Updated `@extenra/sdk` TypeScript definitions (`NetPortLease`, `NetPortReleaseResult`, `NetPortListResult`) and `createTestHost({ initialPortAllocations })` for offline Desktop and Remote Web testing.

## Security

- **Reserved & Conflicting Port Protection**: Blocked allocation of privileged ports (`< 1024`), well-known local service/debugging ports, active Remote Host Bridge ports, and sibling plugin leases.
- **Host-Confined Lease Credentials**: Strictly separated public lease discovery metadata from per-lease authentication credentials so IPC and Remote Bridge responses never expose lease tokens, while outbound loopback requests strip client-supplied host headers before injecting verified lease metadata.
- **Atomic Host-Owned Lease Persistence**: Enforced platform path safety, ancestor directory verification, and atomic `0600` writes with automatic lease cleanup on plugin unload, host reconciliation, and shutdown, while reserving host port metadata filenames from plugin `settingsBridge` claims.
- **Serialized Mutations & Quotas**: Serialized lease allocation, rotation, and release operations with per-plugin and global lease limits plus rotation rate limiting.

## Added

- **`AddonContextV3.net` Port Methods**: `resolvePort(target)`, `listPorts()`, and Desktop-only `allocatePort(target, options)` / `releasePort(target)` gated to `trusted` plugins declaring `permissions.net.localLoopback`.
- **Main Hook `broker.ports`**: Scoped `allocate`, `resolve`, `release`, and `list` helpers provided to `trusted` main hooks with automatic teardown on plugin dispose.
- **Read-Only Remote Host Bridge Endpoints**: Added authenticated read-only loopback port lookup routes so connected Remote Web sessions can resolve host-allocated ports while preventing remote port mutations.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Rebuild connected Remote Web bundles after upgrading:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.8.4...v3.9.0

---

# Extenra v3.9.0 (한국어)

배포일: 2026-12-02

메인 프로세스, 렌더러 `ctx.net`, Preload, Remote Host Bridge 및 `@extenra/sdk` 전반을 아우르는 호스트 소유의 **동적 루프백 포트 할당 계층(Loopback Port Allocation Layer) 및 API**를 도입한 기능·보안 릴리즈입니다. 신뢰(`trusted`) 플러그인과 로컬 동반 서비스가 고정 포트 충돌이나 정적 허용 목록 확장 없이 충돌 없는 `127.0.0.1` 포트를 안전하게 협상할 수 있습니다.

## 핵심 변경사항

- **호스트 소유 동적 루프백 포트 할당 계층**: 프로필의 선호 Named Target 포트가 이미 점유 중이거나 예약된 경우 OS 임시 포트(`127.0.0.1`)로 자동 폴백하고 임대·갱신·해제를 중앙에서 관리하는 메인 프로세스 할당 계층을 구현했습니다.
- **렌더러·메인 훅·원격 브리지 API 확장**: `AddonContextV3`에 `ctx.net.resolvePort()`, `ctx.net.allocatePort()`, `ctx.net.releasePort()`, `ctx.net.listPorts()`를 추가하고, 메인 훅용 `broker.ports` 및 원격 웹용 인증 기반 읽기 전용 포트 조회 경로를 제공했습니다.
- **임대 단위 인증 및 발신 헤더 자동 주입**: 할당된 각 대상 포트에 메인 프로세스와 호스트 전용 플러그인 임대 저장소(`0600`)에만 보관되는 임대 토큰을 발급하고, `localLoopback` 발신 요청 시 브로커가 해당 헤더를 자동 주입하도록 구성했습니다.
- **SDK 타입 및 테스트 호스트 호환**: `@extenra/sdk` TypeScript 정의(`NetPortLease`, `NetPortReleaseResult`, `NetPortListResult`)와 `createTestHost({ initialPortAllocations })` 데스크톱·원격 웹 패리티 지원을 추가했습니다.

## 보안 강화

- **예약 포트 및 서비스 충돌 차단**: 특권 포트(`< 1024`), 주요 로컬 데몬·디버거 포트, 활성 Remote Host Bridge 포트 및 다른 플러그인 임대 포트를 할당 대상에서 차단했습니다.
- **임대 인증 정보의 호스트 격리**: 공개 임대 메타데이터와 임대 인증 토큰 저장소 및 조회 응답을 엄격히 분리해 IPC·Remote Bridge 응답에 토큰이 노출되지 않도록 하고, 루프백 발신 시 클라이언트 측 호스트 헤더를 제거한 뒤 검증된 임대 헤더를 주입합니다.
- **원자적 호스트 파일 저장 및 수명 주기 정리**: 플랫폼 경로·상위 디렉터리 안전성 검증 기반의 `0600` 원자적 저장을 적용하고, 플러그인 비활성화·재조정·호스트 종료 시 임대를 자동 회수하며, `settingsBridge`의 예약 파일명 충돌을 차단했습니다.
- **직렬화 뮤텍스 및 할당 쿼터 적용**: 포트 할당·갱신·해제 연산을 직렬화하고 플러그인별·전역 임대 수 상한 및 회전 쿨다운을 적용했습니다.

## 신규 기능

- **`AddonContextV3.net` 포트 API**: `permissions.net.localLoopback`을 선언한 `trusted` 플러그인에 `resolvePort(target)`, `listPorts()` 및 데스크톱 전용 `allocatePort(target, options)` / `releasePort(target)`를 제공합니다.
- **메인 훅 `broker.ports`**: `trusted` 메인 훅에 `allocate`, `resolve`, `release`, `list` 인터페이스를 제공하며 언로드 시 모든 임대를 자동 해제합니다.
- **원격 호스트 브리지 읽기 전용 조회**: 연결된 Remote Web 세션이 호스트에 할당된 루프백 포트를 조회할 수 있는 인증 기반 읽기 전용 엔드포인트를 추가했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 업그레이드 후 원격 웹(Remote Web) 번들 재생성:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.8.4...v3.9.0
