# ADR-0002: 다중 파일 모듈형 렌더러 애드온 아키텍처 (`AddonManifest.v4`)

[English](0002-multi-file-modular-renderer-addons.md) | **한국어** · [문서 목차](../../guide.ko.md)

- **상태**: 승인됨 (`v6.0.0`)
- **일자**: 2026-12-13
- **적용 범위**: Extenra 데스크톱(`World 998`), 원격 웹(Userscript / MV3), `@extenra/sdk`, 신뢰 정책(`trust-policy.json`)

## 배경

이전 버전(`v5.x` 이하)은 렌더러 애드온을 단일 스크립트 파일(`entry.rendererScript`)로만 적재하고 단일 파일 해시(`integrity.rendererSha256`)로 고정했습니다. 플러그인의 UI 구성, 다국어 리소스, 상태 로직이 커질수록 모든 코드를 한 파일에 몰아넣는 구조는 모듈화·코드 리뷰·유지보수를 어렵게 만들고, 호스트의 정적 분석 경계 밖에서 임의 번들러를 도입하게 만드는 원인이 되었습니다.

## 결정

Extenra `v6.0.0`은 런타임 API 표면(`apiVersion: 3`, `AddonContextV3`)은 유지하면서 매니페스트 및 적재 계층을 **`AddonManifest.v4`** (`schemaVersion: 4`) 기반의 다중 파일 모듈형 번들 구조로 전면 전환합니다:

1. **`entry.rendererBundle` 단일 계약 채택**:
   - 모든 렌더러 애드온은 `entry.rendererBundle = { rootDir, entryFile, format: "cjs" }`를 선언하며, 정렬된 정규화 POSIX 상대 경로와 파일별 SHA-256을 결합한 결정적 머클 해시(`integrity.rendererBundleSha256`)로 번들 트리 전체를 고정합니다.
   - 구버전 `schemaVersion: 3`, `entry.rendererScript`, `integrity.rendererSha256`, 구 `trust-policy.json` 레코드(`rendererSha256`)는 `v6.0.0`에서 하위 호환 없이 제거되며 실패 닫힘(fail-closed)으로 거부됩니다.
2. **무의존성 인메모리 번들 스냅샷 및 봉인 모듈 로더**:
   - 호스트 로더는 단일 원자적 no-follow 순회(`renderer-bundle-snapshot.js`)로 `rootDir` 아래의 허용된 `.js`·`.json` 파일 전체를 메모리에 스냅샷하며, 심볼릭 링크·정션·하드링크(`nlink > 1`)·경로 탈출·대소문자 충돌·크기/개수 상한 초과를 거부합니다.
   - `plugin-module-emitter.js`는 무의존성 구문 검증(`node:vm`)과 표면별 섀도잉 매개변수(원격 웹의 `GM_*` 섀도잉 포함)를 적용한 `registerModules(defineJs, defineJson)` 팩토리를 생성합니다.
   - 공유 렌더러 커널(`kernel.js`)은 `runStagedModuleBundle(runNonce, registerModulesFn, entryKey)`로 팩토리를 1회 실행한 뒤 모듈 레지스트리를 영구 봉인하고, 프로토타입 오염에 안전한 상대 경로 `require()` 해석과 JSON 모듈 동결을 거쳐 진입점 모듈에 `AddonContextV3`를 전달합니다.
3. **교차 모듈 정적 분석 및 선택적 무의존성 `--from-esm`**:
   - `@extenra/sdk`는 `require()` / `exports` 경계를 가로지르는 전체 모듈 그래프(`analyzeModuleGraph`)를 정적으로 분석하여 위험 싱크와 래퍼 경계 이탈을 차단합니다.
   - ES 모듈 문법으로 작성하려는 개발자는 `extenra-addon build --from-esm <dir>`(또는 `pack --from-esm <dir>`) 옵션을 통해 비순환 정적 ESM 그래프를 무의존성으로 표준 CommonJS 번들로 변환할 수 있습니다.
4. **신뢰 정책 `schemaVersion: 2`**:
   - `trust-policy.json`은 `rendererMode: "bundle"` 및 `rendererBundleSha256`을 기록합니다. `v5.x`에서 업그레이드할 때 `trusted` 플러그인은 새 `rendererBundleSha256` 기준으로 1회 재승인이 필요합니다.

## 결과

- **장점**:
  - 외부 번들러 없이도 플러그인을 역할별 `.js`·`.json` 모듈로 깔끔하게 분리할 수 있습니다.
  - 데스크톱(`World 998`), 원격 웹 유저스크립트/MV3, `@extenra/sdk` `createTestHost().mountPluginDir()`가 동일한 모듈 적재 의미론과 무결성 해시를 공유합니다.
  - 신뢰 검증, 원격 브리지 캐시 무효화, 정적 AST 검증이 번들 트리 전체에 일관되게 적용됩니다.
- **트레이드오프**:
  - `v5.x`와의 명시적 비호환 전환입니다: `AddonManifest.v3` 매니페스트와 `v5.x` 신뢰 핀은 `v6.0.0`에서 의도적으로 거부됩니다.
  - `5.x`(`v5.0.1`) 라인은 [SECURITY.ko.md](../../../SECURITY.ko.md)에 따라 지원 종료(치명적 보안 결함만 예외 수정)로 전환됩니다.
