# Extenra 시작하기

[English](getting-started.md) | **한국어** · [문서 목차](guide.ko.md)

이 튜토리얼에서는 Extenra CLI 동작을 확인하고, `@extenra/sdk`로 최소 모듈형 `AddonManifest.v4` 플러그인을 생성·검사·패키징한 뒤 Extenra 호스트 검증기로 확인하는 전 과정을 따라 합니다.

## 사전 요구사항

- Windows, macOS 또는 Linux
- Node.js `24.0.0` 이상
- Git(소스에서 실행하는 경우)

## 1단계: 저장소 복제 및 의존성 설치

```bash
git clone https://github.com/jaeseongs95/extenra.git
cd extenra
npm ci
```

CLI 버전을 확인합니다:

```bash
node bin/addon-host.js --version
```

예상 출력:

```text
6.0.1
```

## 2단계: 호스트 상태 진단 (읽기 전용)

파일을 변경하지 않고 현재 호스트 상태를 확인합니다:

```bash
node bin/addon-host.js --doctor
```

출력된 JSON에서 `hostVersion`, `hostProfileId`, `host.status`, `addons`, `trustPolicy`, `healthy` 필드를 확인할 수 있습니다.

## 3단계: 최소 모듈형 `AddonManifest.v4` 플러그인 생성

동봉된 `@extenra/sdk` CLI로 새 플러그인 골격을 생성합니다:

```bash
node packages/sdk/bin/ag-addon.js init ./my-first-addon my-first-addon
```

다음 파일이 생성됩니다:

- `my-first-addon/addon-manifest.json` (`schemaVersion: 4`, `trustLevel: "restricted"`, `entry.rendererBundle`)
- `my-first-addon/src/index.js` (`AddonContextV3` 및 `require('./ui')` 기반 최소 렌더러 진입점)
- `my-first-addon/src/ui.js` (모듈형 UI 도우미)

## 4단계: 플러그인 검증 및 패키징

매니페스트 스키마, 경로 격리 및 교차 모듈 정적 스크립트 안전성 검사를 실행하고 패키징합니다:

```bash
node packages/sdk/bin/ag-addon.js check ./my-first-addon
node packages/sdk/bin/ag-addon.js pack ./my-first-addon
```

예상 출력(요약):

```json
{
  "ok": true,
  "command": "pack",
  "pluginId": "my-first-addon",
  "rendererBundleSha256": "<64자리-16진수-해시>",
  "rendererBundleFileCount": 2
}
```

`my-first-addon/dist/` 디렉터리에 `addon-manifest.json`, `src/index.js`, `src/ui.js`, `SHA256SUMS.txt`가 생성됩니다.

## 5단계: Extenra 호스트 검증기로 최종 확인

패키징된 매니페스트를 Extenra 호스트 CLI로 검증합니다:

```bash
node bin/addon-host.js --validate ./my-first-addon/dist/addon-manifest.json
```

JSON 출력에 `"ok": true`가 표시되면 정상입니다.

## 다음 단계

- 데스크톱 호스트 설치 및 플러그인 등록 절차는 [설치 및 운영 가이드](installation-and-operations.ko.md)를 참고하세요.
- Tier 1/2/3 UI 작성 및 `createTestHost().mountPluginDir()` 테스트 방법은 [API 레퍼런스](API_V3.ko.md)를 확인하세요.
- `trusted` 권한을 선언하기 전에 [보안 모델 및 신뢰 경계](security-model.ko.md)를 확인하세요.
