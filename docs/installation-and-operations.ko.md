# 설치 및 운영 가이드

[English](installation-and-operations.md) · [문서 목차](guide.ko.md)

이 가이드는 Extenra 데스크톱 및 원격 웹 호스트의 설치, 업그레이드, 앱 자동 업데이트 후 복구, SHA-256 신뢰 승인 관리, Remote Host Bridge 페어링 및 롤백 절차를 안내합니다.

전체 CLI 명령과 옵션 명세는 [CLI 및 설정 레퍼런스](cli-reference.ko.md)를 참고하세요.

## 사전 요구사항

- Node.js `20.0.0` 이상
- `--install`, `--upgrade`, `--reconcile`, `--rollback` 실행 전 대상 데스크톱 앱 완전 종료

## 데스크톱 호스트 설치

1. 대상 데스크톱 애플리케이션을 완전히 종료합니다.
2. 충돌하는 기존 직접 패치가 없는지 진단합니다:

   ```bash
   node bin/addon-host.js --doctor
   ```

3. 공유 호스트 부트스트랩 훅과 스테이징 런타임을 설치합니다:

   ```bash
   node bin/addon-host.js --install
   ```

   `--doctor`에서 레거시 직접 패치 충돌이 감지된 경우 `--replace-legacy` 옵션을 사용합니다:

   ```bash
   node bin/addon-host.js --install --replace-legacy
   ```

4. 설치 상태를 검증합니다:

   ```bash
   node bin/addon-host.js --doctor
   ```

   출력 JSON에서 `"healthy": true`와 `"status": "INSTALLED"`를 확인한 뒤 데스크톱 앱을 실행합니다.

## Extenra 업그레이드

1. 대상 데스크톱 애플리케이션을 종료합니다.
2. 신규 런타임 빌드를 스테이징하고 로더를 갱신합니다:

   ```bash
   node bin/addon-host.js --upgrade
   ```

3. 원격 웹을 함께 사용하는 경우 원격 웹 번들도 재빌드합니다:

   ```bash
   node bin/addon-host.js --profile remote-web --build-remote
   ```

4. 두 표면 모두 `"healthy": true`인지 확인합니다:

   ```bash
   node bin/addon-host.js --doctor
   node bin/addon-host.js --profile remote-web --doctor
   ```

## 네이티브 앱 자동 업데이트 후 복구

대상 데스크톱 앱이 자동 업데이트로 `app.asar`를 교체한 경우, 의도적 롤백 상태를 보존하면서 호스트를 멱등 복구할 수 있습니다:

```bash
node bin/addon-host.js --reconcile
```

복구 직후 데스크톱 앱을 바로 실행하려면 `--launch`를 사용합니다:

```bash
node bin/addon-host.js --launch
```

동일 버전 문자열로 빌드 해시만 바뀐 업데이트가 설치된 경우, 기존 `.orig` 백업을 보관하고 새 원본을 갱신합니다:

```bash
node bin/addon-host.js --install --refresh-orig
```

## 플러그인 등록 및 SHA-256 신뢰 승인

1. 플러그인 매니페스트를 검증하고 등록합니다:

   ```bash
   node bin/addon-host.js --validate /path/to/plugin/addon-manifest.json
   node bin/addon-host.js --register /path/to/plugin/addon-manifest.json
   ```

2. `trustLevel: "trusted"`(또는 `settingsBridge`, `configBridge`, `mainHook`, `document-transform`, `localLoopback` 같은 특권 기능)를 선언한 플러그인은 명시적 SHA-256 신뢰 승인이 필요합니다:

   ```bash
   node bin/addon-host.js trust approve <pluginId>
   ```

3. 승인 목록을 조회하거나 승인을 취소합니다:

   ```bash
   node bin/addon-host.js trust list
   node bin/addon-host.js trust revoke <pluginId>
   ```

4. `node bin/addon-host.js --doctor`를 실행해 `"unapprovedTrustedAddons": []` 상태를 확인합니다.

## 데스크톱 Remote Host Bridge 페어링

1. 데스크톱 앱의 **Settings -> 애드온 관리(Addon Manager)**에서 **Remote Host Bridge**를 활성화합니다(기본 바인딩: `127.0.0.1:19384`).
2. 외부 네트워크나 모바일 브라우저에서 접속하려면 `127.0.0.1:19384` 앞에 HTTPS 리버스 프록시 또는 터널을 구성한 뒤(평문 HTTP 외부 노출 금지) **Public HTTPS URL**을 입력합니다.
3. **페어링 코드 복사** 버튼을 클릭하면 메인 프로세스에서 한 줄 페어링 자격증명이 클립보드로 복사됩니다.
4. 원격 웹 드로어의 **Host Bridge** 탭에 페어링 코드를 붙여 넣고 **Connect**를 클릭합니다.

## 원본 호스트 번들로 롤백

1. 대상 데스크톱 애플리케이션을 종료합니다.
2. 보관된 원본 `app.asar`를 바이트 단위로 복원합니다:

   ```bash
   node bin/addon-host.js --rollback
   ```

   패치 이후 `app.asar`가 외부에서 변경된 경우에는 상태를 확인한 뒤 의도한 경우에만 `--force` 옵션을 사용하세요.

3. `node bin/addon-host.js --status` 출력에서 `"status": "ROLLED_BACK"`을 확인합니다.

## 문제 해결

| 증상 / 오류 코드 | 원인 | 해결 방법 |
| --- | --- | --- |
| `ERR_TARGET_LOCKED_APP_RUNNING` | 대상 데스크톱 앱이 `app.asar` 파일 락을 점유 중 | 대상 데스크톱 앱 프로세스를 모두 종료한 뒤 명령을 다시 실행합니다 |
| `ERR_ORIG_BUILD_MISMATCH` | 동일 버전 문자열이지만 앱 빌드 해시가 변경됨 | `node bin/addon-host.js --install --refresh-orig`로 기존 `.orig`를 보관 후 재패치합니다 |
| `ERR_LEGACY_CONFLICT` | `app.asar`에 비관리 레거시 직접 패치가 남아 있음 | `node bin/addon-host.js --install --replace-legacy`를 실행합니다 |
| `--doctor`에 `unapprovedTrustedAddons` 표시 | `trusted` 플러그인이 새로 등록되거나 번들 해시가 변경됨 | 플러그인 번들을 확인한 뒤 `node bin/addon-host.js trust approve <pluginId>`를 실행합니다 |
| `ERR_TRUST_POLICY_READ_FAILED` | `trust-policy.json` 손상 또는 읽기 실패 | 호스트 데이터 디렉터리의 `trust-policy.json`을 복구한 뒤 `--doctor`를 다시 실행합니다 |
