# Extenra v6.0.3 Release Notes

**English** | [한국어](#한국어) · [Release Archive](README.md)

- **Version**: `6.0.3`
- **Release Date**: `2026-12-16`
- **Type**: Patch release (`6.0.x` in-app self-update compatibility & bundled Remote Web builder)

## Summary

Extenra `v6.0.3` closes two real-world gaps encountered after upgrading an existing installation via the **in-app Host Self-Updater** (where `addon-host-loader.js` keeps its previously generated profile configuration and `host-cli.json` may still point to an older `npx` cache):

### Fixed

1. **Legacy loader shim HTTP/HTTPS loopback ConnectRPC auto-detection**
   - When an older `addon-host-loader.js` shim omits `postWriteRpc.baseUrlFns` and does not explicitly pin `protocol`, `config-post-write-rpc` now automatically derives matching `*BaseUrl` getter names from `portFns` (for example, `*Port` → `*BaseUrl`), validates the returned loopback URL with strict fail-closed loopback bounds (`http:`/`https:`, loopback host, explicit port), and falls back to `portFns` + `https:` if absent.
   - Existing users upgrading via the in-app Host Self-Updater immediately gain Antigravity Desktop `v2.41.1+` HTTP Language Server compatibility without needing to regenerate `addon-host-loader.js` via CLI.

2. **Self-contained zero-dependency Remote Web builder inside `dist/runtime/`**
   - `dist/runtime/` now ships its own SHA-256-verified, zero-dependency Remote Web builder entrypoint (`tools/build-remote-cli.cjs`), verified with zero AST violations by `build-runtime`.
   - `host-admin-service` now prefers the active staged runtime's matching-version builder over stale `host-cli.json` (`_npx` cache) entries when executing in-app Remote Web bundle rebuilds or generating rebuild commands, ensuring in-app host updates immediately upgrade the in-app Remote Web builder as well.

## Upgrade & Compatibility

- **Runtime requirement**: Node.js `>= 24.0.0`, `AddonManifest.v4` (`schemaVersion: 4`).
- **In-app Host Self-Update**: Works seamlessly from `v6.0.0` / `v6.0.1` / `v6.0.2` without requiring a separate CLI re-install.
- **CLI Upgrade**: Close the host application and run `npx -y @extenra/host@6.0.3 --upgrade`.

## Verification

- All 5 static & integrity checks passed (`check:solid`, `check:sdk`, `check:runtime`, `check:remote`, `check:hub`).
- Added end-to-end regression tests covering in-app self-update over a legacy `v6.0.1`-format loader shim against live loopback HTTP/HTTPS ConnectRPC servers and zero-`node_modules` isolated staged-runtime Remote Web rebuilds when a stale `host-cli.json` points to an older/failing CLI.
- Passed full Windows, non-root Docker Linux, and GitHub Actions 3-OS CI (`ubuntu-latest`, `macos-latest`, `windows-latest`) suites, plus Quality Gate checks and signed npm OIDC publishing for `@extenra/host@6.0.3` and `@extenra/sdk@6.0.3`.

---

# 한국어

[English](#extenra-v603-release-notes) | **한국어** · [릴리즈 목록](README.ko.md)

- **버전**: `6.0.3`
- **배포일**: `2026-12-16`
- **유형**: 패치 릴리즈 (`6.0.x` 인앱 호스트 자가 업데이트 호환 및 내장 무의존 원격 웹 빌더 도입)

## 핵심 요약

Extenra `v6.0.3`은 기존 설치 환경에서 **인앱 호스트 자가 업데이트**로 업그레이드할 때 발생할 수 있는 두 가지 실제 운용 공백(`addon-host-loader.js`의 구형 프로필 설정 잔존 및 `host-cli.json`의 구버전 `_npx` 캐시 참조)을 근본적으로 해결합니다.

### 수정 사항

1. **구형 로더 심의 HTTP/HTTPS 루프백 ConnectRPC 자동 탐지**
   - 인앱 호스트 자가 업데이트 후 `addon-host-loader.js`에 `postWriteRpc.baseUrlFns`가 생략되고 `protocol`이 명시 고정되지 않은 구형 심이 남아 있더라도, `config-post-write-rpc`가 `portFns`(`*Port`)에 대응하는 `*BaseUrl` 게터를 자동 유추해 엄격한 루프백 검증(`http:`/`https:`, 루프백 호스트, 명시적 포트) 후 프로토콜을 동적으로 맞춥니다(게터가 없거나 비어 있으면 기존 `portFns` + `https:`로 안전하게 폴백).
   - 기존 사용자가 CLI `--upgrade`를 별도 실행하지 않고 인앱 자가 업데이트만 수행해도 Antigravity Desktop `v2.41.1+`의 HTTP Language Server와 즉시 정상 연동됩니다.

2. **스테이징 런타임(`dist/runtime/`) 자체 내장 무의존 원격 웹 빌더 도입**
   - `dist/runtime/` 내부에 `build-manifest.json` SHA-256 검증과 AST 무의존성 검증을 통과한 자체 원격 웹 빌더 진입점(`tools/build-remote-cli.cjs`)을 기본 포함합니다.
   - `host-admin-service`가 인앱 **지금 원격 번들 빌드** 실행 및 명령 생성 시 구버전 `host-cli.json`(`_npx` 캐시)보다 현재 실행 중인 스테이징 런타임 자체의 동일 버전 빌더를 우선 사용하므로, 인앱 호스트 업데이트만으로 원격 웹 빌더까지 함께 최신화됩니다.

## 업그레이드 및 호환성 안내

- **요구 환경**: Node.js `>= 24.0.0`, `AddonManifest.v4` (`schemaVersion: 4`).
- **인앱 호스트 자가 업데이트**: `v6.0.0` / `v6.0.1` / `v6.0.2`에서 별도 CLI 재설치 없이 바로 업데이트·재시작하면 즉시 적용됩니다.
- **CLI 업그레이드**: 호스트 앱 종료 후 `npx -y @extenra/host@6.0.3 --upgrade` 실행.

## 검증 요약

- 정적·무결성 게이트 5종(`check:solid`, `check:sdk`, `check:runtime`, `check:remote`, `check:hub`) 전량 통과.
- 구형 `v6.0.1` 로더 심 위 인앱 자가 업데이트 → 실제 로컬 HTTP/HTTPS ConnectRPC 서버 호출 E2E 및 구버전/실패 `host-cli.json` 존재 시 무 `node_modules` 격리 `dist/runtime/` 내장 원격 빌더 실빌드 회귀 테스트 추가·통과.
- 로컬 Windows, 비루트 Docker Linux 및 GitHub Actions 3-OS CI(`ubuntu-latest`, `macos-latest`, `windows-latest`), 품질 게이트, `@extenra/host@6.0.3`·`@extenra/sdk@6.0.3` npm OIDC 자동 배포 검증 완료.
