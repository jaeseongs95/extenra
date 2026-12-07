# Extenra v4.0.0 (2026-12-07)

Major runtime baseline and developer experience release raising the minimum supported Node.js runtime to **Node.js `>= 24.0.0` (Active LTS)** — aligning the CLI, CI, SDK templates, and Electron 45 bundled runtime — modernizing the codebase onto Node 24 native standard APIs, and adding comprehensive JSDoc type contracts across core, runtime, adapter, SDK, and build modules while preserving the zero-dependency staged runtime architecture.

## Breaking Changes

- **Minimum Node.js Version Raised to `>= 24.0.0`**: Extenra (`extenra`) and `@extenra/sdk` now require **Node.js 24.0.0 or newer** (`engines.node: ">=24.0.0"`). Running the host CLI or `@extenra/sdk` CLI on Node.js `< 24` now fails fast with a clear `ERR_UNSUPPORTED_NODE_VERSION` diagnostic.
- **CI & Reusable Addon Release Workflow Template**: Updated repository CI and `@extenra/sdk` reusable addon release workflow templates to run on Node.js `24`.
- **Addon Compatibility**: Existing `AddonManifest.v1`, `AddonManifest.v2`, and `AddonManifest.v3` plugins remain **100% compatible** without code changes.

## Added

- **Fail-Fast Node.js Runtime Version Guard**: Added `src/core/node-version-guard.js` (`MIN_NODE_MAJOR`, `MIN_NODE_RANGE`, `parseNodeMajor`, `checkNodeVersion`, `assertSupportedNodeVersion`) and matching zero-dependency guards in both host and `@extenra/sdk` CLI entry points.
- **Comprehensive JSDoc Type Documentation**: Added structured JSDoc `@typedef`, `@param`, and `@returns` contracts across all `src/core/` policy and validator modules, `packages/sdk/` (aligned 1:1 with `packages/sdk/index.d.ts`), `bin/`, `src/cli/`, `scripts/`, and public `src/runtime/` and `src/adapters/` factories — improving IDE autocomplete and contract clarity with zero extra build or runtime dependencies.

## Changed

- **Node.js 24 Native Standard API Modernization**:
  - Replaced one-shot `crypto.createHash('sha256').update(...).digest(...)` calls across host adapters, main-process services, SDK CLI, and build/release scripts with Node 24's one-shot `crypto.hash('sha256', ...)`.
  - Replaced exception-based `try { new URL(...) } catch` blocks across core and main-process modules with non-throwing `URL.parse(...)`.
  - Adopted native `AbortSignal.any(...)` in the main-process outbound fetch broker to combine internal request cancellation with external `AbortSignal` instances cleanly without manual listener teardown leaks (while retaining compatibility with duck-typed signal objects).
  - Adopted ES2025 `Set.prototype.isSubsetOf(...)`, ES2023 `Array.prototype.toReversed()` / `Array.prototype.toSorted(...)`, and `Object.hasOwn(...)` across Node/core/SDK/script modules while preserving isolated-world prototype-tampering defenses in browser bundles.
- **Documentation & Security Policy Synchronization**: Updated English and Korean README, getting started, installation/operations guides, and [SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v4.0.0/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v4.0.0/SECURITY.ko.md) for the `4.0.x` release line and Node.js `>= 24.0.0` baseline.

## Upgrading & Verification

- Ensure your environment is running **Node.js `>= 24.0.0`**, then upgrade an existing desktop installation:

```bash
node -v
node ./bin/addon-host.js --upgrade
```

- Restart the desktop host application after upgrading, then rebuild connected Remote Web bundles:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.10.3...v4.0.0

---

# Extenra v4.0.0 (한국어)

배포일: 2026-12-07

최소 지원 Node.js 런타임을 **Node.js `>= 24.0.0` (Active LTS)**으로 상향하여 CLI·CI·SDK 템플릿과 Electron 45 내장 런타임 기준을 일치시키고, 코어·런타임·어댑터·SDK·빌드 스크립트 전반을 Node 24 네이티브 표준 API로 현대화하며, 무의존성 스테이징 런타임 구조를 유지한 채 JSDoc 타입 계약 문서화를 전면 도입한 메이저 릴리즈입니다.

## 주요 호환성 변경 (Breaking Changes)

- **최소 지원 Node.js 버전 `>= 24.0.0` 상향**: Extenra(`extenra`)와 `@extenra/sdk`는 이제 **Node.js 24.0.0 이상**을 요구합니다(`engines.node: ">=24.0.0"`). Node.js `24` 미만 환경에서 호스트 CLI 또는 `@extenra/sdk` CLI를 실행하면 명확한 `ERR_UNSUPPORTED_NODE_VERSION` 안내와 함께 즉시 중단(fail-fast)됩니다.
- **CI 및 애드온 릴리즈 워크플로 템플릿 업데이트**: 저장소 CI 및 `@extenra/sdk` 재사용 애드온 릴리즈 워크플로 템플릿 실행 환경을 Node.js `24`로 통일했습니다.
- **기존 애드온 호환성**: 기존 `AddonManifest.v1`, `AddonManifest.v2`, `AddonManifest.v3` 플러그인은 코드 수정 없이 **100% 호환**됩니다.

## 추가된 기능

- **Fail-Fast Node.js 최소 버전 런타임 가드**: `src/core/node-version-guard.js`(`MIN_NODE_MAJOR`, `MIN_NODE_RANGE`, `parseNodeMajor`, `checkNodeVersion`, `assertSupportedNodeVersion`) 및 호스트·`@extenra/sdk` CLI 진입점의 무의존성 버전 검사 가드를 추가했습니다.
- **JSDoc 타입 계약 문서화 전면 도입**: `src/core/` 전 정책·검증 모듈, `packages/sdk/`(`packages/sdk/index.d.ts`와 1:1 정렬), `bin/`, `src/cli/`, `scripts/`, 핵심 `src/runtime/` 및 `src/adapters/` 공개 팩토리에 구조화된 JSDoc(`@typedef`, `@param`, `@returns`)을 도입해 추가 빌드/런타임 의존성 없이 IDE 자동완성과 계약 명확성을 높였습니다.

## 변경된 사항

- **Node.js 24 네이티브 표준 API 현대화**:
  - 호스트 어댑터, 메인 프로세스 서비스, SDK CLI, 빌드·릴리즈 스크립트 전반의 단발성 `crypto.createHash('sha256').update(...).digest(...)` 호출을 Node 24 원샷 `crypto.hash('sha256', ...)`으로 전환했습니다.
  - 코어 및 메인 프로세스 모듈의 예외 기반 `try { new URL(...) } catch` 블록을 비예외 반환 `URL.parse(...)`로 정리했습니다.
  - 메인 프로세스 발신 fetch 브로커에 표준 `AbortSignal.any(...)`를 적용해 내부 요청 취소와 외부 `AbortSignal`을 수동 리스너 정리 누수 없이 결합했습니다(덕-타이핑 모의 시그널 하위 호환 유지).
  - Node·코어·SDK·스크립트 계층 전반에 ES2025 `Set.prototype.isSubsetOf(...)`, ES2023 `Array.prototype.toReversed()` / `Array.prototype.toSorted(...)`, `Object.hasOwn(...)`을 적용했으며 브라우저 격리 월드의 프로토타입 오염 방어 로직은 그대로 보존했습니다.
- **문서 및 보안 정책 동기화**: 영문·한글 README, 시작하기, 설치 및 운영 가이드와 [SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v4.0.0/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v4.0.0/SECURITY.ko.md)를 `4.0.x` 지원 라인 및 Node.js `>= 24.0.0` 기준으로 동기화했습니다.

## 업그레이드 및 검증 정보

- 실행 환경이 **Node.js `>= 24.0.0`**인지 확인한 뒤 기존 데스크톱 설치 환경을 업그레이드하세요:

```bash
node -v
node ./bin/addon-host.js --upgrade
```

- 업그레이드 후 데스크톱 호스트 앱을 1회 재시작하고 원격 웹(Remote Web) 번들을 다시 빌드하세요:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.10.3...v4.0.0
