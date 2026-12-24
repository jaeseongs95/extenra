[English](analyzer-policy.md) | **한국어** · [문서 목차](guide.ko.md)

# 정적 분석기 정책 v1

이 레퍼런스는 `ag-addon`(`extenra-addon`)과 `scripts/build-remote.js`가 공유하는 버전화 정적 분석 계약인 `AnalyzerPolicyV1`을 정의합니다.

## 정책 버전과 개정 번호

| 필드 | 값 | 의미 |
| --- | --- | --- |
| `policyVersion` | `1` | 비보안 규칙 호환성과 적합성 테스트 계약을 고정하는 주 버전 |
| `policyRevision` | `1.0` | 보안 필수 `CONFIRMED_SINK` 규칙이 강화될 때 증가하는 개정 번호 |
| 정본 모듈 | `packages/sdk/src/analyzer-policy.js` | SDK와 런타임 도구 산출물에 함께 포함되는 단일 진실 공급원 |

`6.x` 라인의 매니페스트는 `schemas/addon-manifest.v4.schema.json`에 정책 필드를 추가하지 않습니다. 정책 버전은 CLI 옵션으로 지정합니다.

## 규칙 계층

| 계층 | 기본 심각도 | 변경 정책 |
| --- | --- | --- |
| `CONFIRMED_SINK` | `error` | 확정된 코드 실행, DOM, URI, Blob URL, 모듈, 구문 분석 위험 요소입니다. 보안 강화는 `policyRevision` 증가와 함께 즉시 적용합니다. |
| `DYNAMIC_TARGET` | `error` | 특권 리시버에 대한 미해석 동적 대상입니다. 비보안 신규 제한은 주 `policyVersion` 상향 전 `warn` 단계를 거칩니다. |
| `ANALYZER_LIMIT` | `error` | 정적 폴딩, 호출 대상 해석, 번들 분석 예산 한계입니다. 변경 시 적합성 코퍼스 회귀 0건을 확인해야 합니다. |

## 규칙 카탈로그

| 규칙 ID | 계층 | 해결 방법 |
| --- | --- | --- |
| `EXA-EVAL-001` | `CONFIRMED_SINK` | 동적 코드 실행, 문자열 타이머, 생성자 우회, 동적 `import()`를 제거합니다. |
| `EXA-DOM-001` | `CONFIRMED_SINK` | 선언형 `h()` 요소, `textContent`, 정적 비이벤트 속성 이름을 사용합니다. |
| `EXA-URI-001` | `CONFIRMED_SINK` | 검증된 `https:` 또는 안전한 상대 URL만 허용하고 스크립트 실행 스킴을 거부합니다. |
| `EXA-BLOB-001` | `CONFIRMED_SINK` | 허용 목록 MIME 타입과 함께 `ctx.files.exportText({ filename, content, mimeType })` 사용을 권장합니다. |
| `EXA-MOD-001` | `CONFIRMED_SINK` | 정적 상대 CommonJS `require()` 호출과 안전한 JSON 키만 사용합니다. |
| `EXA-PARSE-001` | `CONFIRMED_SINK` | 번들의 모든 JavaScript 및 JSON 모듈이 유효한 UTF-8 및 표준 ECMAScript인지 확인합니다. |
| `EXA-DYN-DOM-001` | `DYNAMIC_TARGET` | 요소 생성, 속성, 핸들러 API에 정적 문자열 리터럴을 전달합니다. |
| `EXA-DYN-URI-001` | `DYNAMIC_TARGET` | URI 속성에 대입하기 전에 정적 헬퍼로 URL 값을 검증하고 정규화합니다. |
| `EXA-DYN-CALL-001` | `DYNAMIC_TARGET` | 동적 대괄호 분기를 `Map`/`Set` 조회 또는 명시적 허용 목록 `switch`로 교체합니다. |
| `EXA-LIMIT-FOLD-001` | `ANALYZER_LIMIT` | `Map`/`Set`, `Object.hasOwn` 조회 헬퍼 또는 더 작은 리터럴 집합으로 식을 단순화합니다. |
| `EXA-LIMIT-CALL-001` | `ANALYZER_LIMIT` | 함수를 직접 호출하거나 명시적 허용 목록 `Map` 또는 `switch`로 분기합니다. |
| `EXA-LIMIT-BUDGET-001` | `ANALYZER_LIMIT` | 순환 공유 상태를 줄이거나 대용량 생성 데이터를 정적 JSON 모듈로 분리합니다. |
| `EXA-POLICY-001` | `ANALYZER_LIMIT` | 보고된 위치를 확인하고 정적 선언형 호스트 API를 사용합니다. |

## 허용 내보내기 MIME 타입

`ctx.files.exportText()`와 정적 분석기는 아래 기본 허용 목록을 공유합니다.

- `application/json`
- `text/plain`
- `text/markdown`
- `text/csv`
- `application/yaml`
- `application/x-yaml`
- `text/yaml`
- `application/toml`

정적 `Blob`/`File` 객체 URL은 `SAFE_NON_EXECUTABLE_MEDIA_MIMES`에 정의된 고정 비실행 `image/*`, `audio/*`, `video/*`, `font/*` 하위 타입과 선택적 `;charset=utf-8` 접미사도 허용합니다. 비ASCII 문자, 제어 문자, 추가 파라미터, `application/octet-stream`은 거부합니다.

## CLI 옵션과 출력

```text
ag-addon <check|dev|build|pack> [--manifest <path>] [--policy <1>] [--format <json|text>] [dir]
```

| 플래그 | 값 | 실패 코드 |
| --- | --- | --- |
| `--policy` | `1` | `ERR_SDK_UNSUPPORTED_POLICY_VERSION` (종료 코드 `1`) |
| `--format` | `json` (기본값), `text` | `ERR_INVALID_CLI_OPTION` (종료 코드 `1`) |

`check`, `dev`, `build`, `pack`의 모든 JSON 결과는 다음 필드를 포함합니다.

- `policyVersion`: 정수 계약 버전 (`1`)
- `policyRevision`: 문자열 개정 번호 (`"1.0"`)
- `diagnostics`: `(ruleId, file, line, column)` 기준으로 중복 제거된 `{ ruleId, tier, severity, file, line, column, message, remediation }` 배열
- `errors`: 하위 호환성을 위해 유지되는 요약 문자열 배열

줄·열 번호는 래퍼 헤더 및 shebang 오프셋을 차감하여 원본 모듈 파일 좌표로 매핑됩니다.
