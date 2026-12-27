# Extenra v6.0.4 Release Notes

**English** | [한국어](#한국어) · [Release Archive](https://github.com/jaeseongs95/extenra/blob/v6.0.4/docs/releases/README.md)

- **Version**: `6.0.4`
- **Release Date**: `2026-12-16`
- **Runtime `buildSha8`**: `7a86d2c2` (`76` files)
- **Host Library (`antigravity-remote-host.lib.js`) SHA-256**: `a55c6f6e12ede39bb8a067edc9dff5b8446026aa9e68420b99118faf28909ca3`
- **Type**: Patch release (`6.0.x` in-app self-update compatibility, bundled Remote Web builder, and `@extenra/host` npm packaging fix; supersedes unreleased tag `v6.0.3`)

## Summary

Extenra `v6.0.4` delivers the complete in-app Host Self-Updater compatibility fixes (legacy loader shim HTTP/HTTPS loopback ConnectRPC auto-detection, self-contained zero-dependency Remote Web builder inside `dist/runtime/`, and 2.2× faster cross-module static analysis) while fixing `@extenra/host` npm tarball packaging so `npx @extenra/host --build-remote` includes the bundled Acorn parser cleanly.

### Fixed

1. **Legacy loader shim HTTP/HTTPS loopback ConnectRPC auto-detection**
   - When an older `addon-host-loader.js` shim omits `postWriteRpc.baseUrlFns` and does not explicitly pin `protocol`, `config-post-write-rpc` automatically derives matching `*BaseUrl` getter names from `portFns` (for example, `*Port` → `*BaseUrl`), validates the returned loopback URL with strict fail-closed loopback bounds (`http:`/`https:`, loopback host, explicit port), and falls back to `portFns` + `https:` if absent.
   - Existing users upgrading via the in-app Host Self-Updater immediately gain Antigravity Desktop `v2.41.1+` HTTP Language Server compatibility without needing to regenerate `addon-host-loader.js` via CLI.

2. **Self-contained zero-dependency Remote Web builder inside `dist/runtime/` & 2.2× faster analysis**
   - `dist/runtime/` ships its own SHA-256-verified, zero-dependency Remote Web builder entrypoint (`tools/build-remote-cli.cjs`), verified with zero AST violations by `build-runtime`.
   - `host-admin-service` prefers the active staged runtime's matching-version builder over stale `host-cli.json` (`_npx` cache) entries when executing in-app Remote Web bundle rebuilds or generating rebuild commands.
   - Copy-on-write branching bindings and converged SCC skipping in `@extenra/sdk`'s cross-module analyzer cut multi-addon in-app rebuild times by more than half with byte-identical build outputs.

3. **Standalone `@extenra/host` npm tarball packaging & CI parity**
   - Included `packages/sdk/dist/acorn.cjs` in `@extenra/host`'s `package.json` `files` manifest so `npx -y @extenra/host@6.0.4 --build-remote` resolves the bundled parser in isolated npm installs.
   - Added isolated `@extenra/host` `npm pack` smoke verification (`--version`, package entry load, `--build-remote`, and zero-dependency `dist/runtime/tools/build-remote-cli.cjs`) to both unit tests and 3-OS CI.

## Upgrade & Compatibility

- **Runtime requirement**: Node.js `>= 24.0.0`, `AddonManifest.v4` (`schemaVersion: 4`).
- **In-app Host Self-Update**: Works seamlessly from `v6.0.0` / `v6.0.1` / `v6.0.2` without requiring a separate CLI re-install.
- **CLI Upgrade**: Close the host application and run `npx -y @extenra/host@6.0.4 --upgrade`.
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v6.0.2...v6.0.4

---

# 한국어

[English](#extenra-v604-release-notes) | **한국어** · [릴리즈 목록](https://github.com/jaeseongs95/extenra/blob/v6.0.4/docs/releases/README.ko.md)

- **버전**: `6.0.4`
- **배포일**: `2026-12-16`
- **런타임 `buildSha8`**: `7a86d2c2` (`76`개 파일)
- **호스트 라이브러리 (`antigravity-remote-host.lib.js`) SHA-256**: `a55c6f6e12ede39bb8a067edc9dff5b8446026aa9e68420b99118faf28909ca3`
- **유형**: 패치 릴리즈 (`6.0.x` 인앱 호스트 자가 업데이트 호환·내장 무의존 원격 웹 빌더 및 `@extenra/host` npm 패키징 수정, 미발행 태그 `v6.0.3` 대체)

## 핵심 요약

Extenra `v6.0.4`는 기존 설치 환경에서 **인앱 호스트 자가 업데이트** 시 발생하던 두 가지 운용 공백(구형 로더 심의 `baseUrlFns` 누락, 구버전 `_npx` 캐시 CLI 재빌드 참조)과 멀티 애드온 분석 지연(2.2배 단축)을 해결하며, `@extenra/host` npm 타르볼에 번들 Acorn 파서(`packages/sdk/dist/acorn.cjs`)가 정상 포함되도록 패키징을 보완한 공식 패치 릴리즈입니다.

### 수정 사항

1. **구형 로더 심의 HTTP/HTTPS 루프백 ConnectRPC 자동 탐지**
   - 인앱 호스트 자가 업데이트 후 `addon-host-loader.js`에 `postWriteRpc.baseUrlFns`가 생략되고 `protocol`이 명시 고정되지 않은 구형 심이 남아 있더라도, `config-post-write-rpc`가 `portFns`(`*Port`)에 대응하는 `*BaseUrl` 게터를 자동 유추해 엄격한 루프백 검증(`http:`/`https:`, 루프백 호스트, 명시적 포트) 후 프로토콜을 동적으로 맞춥니다(게터가 없거나 비어 있으면 기존 `portFns` + `https:`로 폴백).
   - CLI `--upgrade`를 별도 실행하지 않고 인앱 자가 업데이트만 수행해도 Antigravity Desktop `v2.41.1+`의 HTTP Language Server와 즉시 정상 연동됩니다.

2. **스테이징 런타임(`dist/runtime/`) 자체 내장 무의존 원격 웹 빌더 및 정적 분석 2.2배 고속화**
   - `dist/runtime/` 내부에 `build-manifest.json` SHA-256 검증과 AST 무의존성 검증을 통과한 자체 원격 웹 빌더 진입점(`tools/build-remote-cli.cjs`)을 기본 포함합니다.
   - `host-admin-service`가 인앱 **지금 원격 번들 빌드** 실행 및 명령 생성 시 구버전 `host-cli.json`(`_npx` 캐시)보다 현재 실행 중인 스테이징 런타임 자체의 동일 버전 빌더를 우선 사용합니다.
   - `@extenra/sdk` 교차 모듈 정적 분석기의 분기 바인딩 copy-on-write 최적화 및 수렴 SCC 생략으로 바이트 동일 출력은 유지하면서 실설치 다중 애드온 재빌드 시간을 절반 이하로 단축했습니다.

3. **독립 `@extenra/host` npm 타르볼 패키징 보완 및 CI 스모크 검증 추가**
   - 루트 `package.json`의 `files` 목록에 `packages/sdk/dist/acorn.cjs`를 포함해 격리된 npm 설치 환경에서도 `npx -y @extenra/host@6.0.4 --build-remote`가 정상 실행되도록 수정했습니다.
   - 단위 테스트 및 3-OS CI에 `@extenra/host` 타르볼 격리 스모크 테스트(`--version`, 모듈 진입점 로드, `--build-remote`, 무의존 `dist/runtime/tools/build-remote-cli.cjs`)를 상시 추가했습니다.

## 업그레이드 및 호환성 안내

- **요구 환경**: Node.js `>= 24.0.0`, `AddonManifest.v4` (`schemaVersion: 4`).
- **인앱 호스트 자가 업데이트**: `v6.0.0` / `v6.0.1` / `v6.0.2`에서 별도 CLI 재설치 없이 바로 업데이트·재시작하면 즉시 적용됩니다.
- **CLI 업그레이드**: 호스트 앱 종료 후 `npx -y @extenra/host@6.0.4 --upgrade` 실행.
- **전체 변경 비교**: https://github.com/jaeseongs95/extenra/compare/v6.0.2...v6.0.4
