# CLI 및 설정 레퍼런스

[English](cli-reference.md) · [문서 목차](guide.ko.md)

이 문서는 `extenra`(`addon-host`, `antigravity-addons`) 호스트 CLI와 `@extenra/sdk`(`extenra-addon`, `ag-addon`) 개발자 CLI의 명령, 옵션, 설정 파일 및 주요 오류 코드 정본입니다.

## 호스트 CLI (`extenra` / `addon-host`)

실행 형식:

```bash
extenra [options] <command>
# 로컬 체크아웃에서 실행할 경우:
node bin/addon-host.js [options] <command>
```

### 명령어 목록

| 명령어 | 상태 변경 | 설명 |
| --- | :---: | --- |
| `--status` | 아니오 | 선택한 호스트 프로필의 읽기 전용 JSON 상태 리포트 출력 |
| `--doctor` | 아니오 | 호스트 무결성, 레거시 충돌, 신뢰 정책을 읽기 전용으로 진단 |
| `--validate <manifest.json>` | 아니오 | `AddonManifest` (v1/v2/v3) 스키마·경로·정책 검증 |
| `--register <manifest.json>` | 예 | 매니페스트 검증 후 `addons.d/`에 원자적 등록 |
| `--unregister <pluginId>` | 예 | `addons.d/`에서 플러그인 매니페스트 등록 해제 |
| `--install-github <url> [--ref <ref>]` | 예 | `trusted-sources.json` 및 릴리즈 체크섬/서명 검증 후 GitHub 저장소에서 Extenra 호환 플러그인 설치·등록 |
| `update check [--host \| --plugins]` | 예 | 신뢰 GitHub Release 기준으로 Extenra 호스트 및 소스 연결 플러그인 업데이트 확인 및 `update-state.json` 갱신 |
| `update host [--ref <tag>]` | 예 | 검증된 Extenra 런타임 릴리즈를 `runtime/<sha8>/`에 스테이징하고 `addon-host-loader.js` 원자적 교체 |
| `update plugin <pluginId> [--ref <tag>]` | 예 | 불변 GitHub Release에서 소스 연결된 플러그인 업데이트(`data/` 보존, `trusted` 신뢰 게이트 유지) |
| `update bind <pluginId> <url>` | 예 | 등록된 플러그인에 신뢰 GitHub 저장소 소스를 `plugin-sources.json`으로 연결 |
| `trust-source list` | 아니오 | `trusted-sources.json` 허용 목록, 호스트 소스, 자동 업데이트 설정 조회 |
| `trust-source add-owner <owner>` | 예 | `trusted-sources.json`에 GitHub 소유자/조직 추가 |
| `trust-source remove-owner <owner>` | 예 | `trusted-sources.json`에서 GitHub 소유자/조직 제거 |
| `trust-source add-repo <owner/repo> [opts]` | 예 | 저장소 항목 추가(`--pubkey <pem>`, `--require-sig`, `--plugin-ids <a,b>`) |
| `trust-source remove-repo <owner/repo>` | 예 | `trusted-sources.json`에서 저장소 항목 제거 |
| `--install [--replace-legacy] [--refresh-orig]` | 예 | 스테이징 런타임 배치 및 공유 데스크톱 부트스트랩 훅 설치 |
| `--upgrade [--replace-legacy] [--refresh-orig]` | 예 | 이전 버전에서 스테이징 런타임 및 로더 심 업그레이드 |
| `--reconcile [--handoff] [--relaunch]` | 예 | 네이티브 앱 자동 업데이트 이후 호스트 부트스트랩 멱등 복구 |
| `--launch` | 예 | 종료 상태에서 `--reconcile` 실행 후 대상 데스크톱 앱 실행 |
| `--rollback [--force]` | 예 | 백업에서 원본 `app.asar`를 바이트 단위로 복원 |
| `trust approve <pluginId>` | 예 | `trusted` 플러그인의 SHA-256 해시를 `trust-policy.json`에 승인 등록 |
| `trust revoke <pluginId>` | 예 | 플러그인의 SHA-256 신뢰 승인 취소 |
| `trust list` | 아니오 | 승인된 플러그인 SHA-256 목록 조회 |
| `--build-remote [options]` | 예 | 원격 웹 유저스크립트, 호스트 라이브러리, MV3 확장 산출물 빌드 |
| `--build-addon-userscript --manifest <file>` | 예 | 개별 애드온용 공개 HTTPS `@require` `<pluginId>.user.js` 및 `.meta.js` 빌드 |
| `--serve-remote [--once] [--ttl 300]` | 아니오 | 토큰화된 임시 동일 Wi-Fi LAN 전송 서버 및 터미널 QR 실행 |
| `--version`, `-v` | 아니오 | 설치된 Extenra 버전 출력 |
| `--help`, `-h` | 아니오 | CLI 사용법 요약 출력 |

### 전역 및 빌드 옵션

| 옵션 | 기본값 | 적용 대상 | 설명 |
| --- | --- | --- | --- |
| `--profile <alias\|path>` | `desktop` | 전체 명령 | 내장 별칭(`desktop`, `remote-web`) 또는 사용자 정의 `HostProfile` 모듈 경로 |
| `--replace-legacy` | `false` | `--install`, `--upgrade` | 설치 시 기존 비관리 레거시 직접 패치 대체 |
| `--refresh-orig` | `false` | `--install`, `--upgrade` | 동일 버전의 빌드 해시 변경 시 기존 `.orig`를 보관 후 새로 갱신 |
| `--force` | `false` | `--rollback` | 패치 후 `app.asar` 해시가 달라진 경우에도 강제 복원 |
| `--out-dir <path>` | 프로필 기본 경로 | `--build-remote`, `--build-addon-userscript` | 원격 웹 빌드 산출물 출력 디렉터리 |
| `--no-addons` | `false` | `--build-remote` | 애드온 없이 호스트 전용 번들만 생성 |
| `--update-base-url <https-url>` | 프로필 기본 URL | `--build-remote`, `--build-addon-userscript` | `@updateURL`·`@downloadURL` 헤더용 HTTPS 기본 주소 |
| `--host-lib-url <https-url>` | 최신 Extenra 릴리즈 | `--build-addon-userscript` | `@require` 호스트 라이브러리 HTTPS 주소(`#sha256=<64-hex>` 핀닝 지원) |
| `--connect <hostname>` | 없음 | `--build-addon-userscript` | 반복 가능한 공개 FQDN `@connect` 항목(와일드카드 차단) |
| `--grant-xhr` | `false` | `--build-addon-userscript` | 독립형 HTTPS 요청을 위한 `@grant GM_xmlhttpRequest` 포함 |
| `--include-offline-config-bridge` | `false` | `--build-remote` | `configBridge` 선언 플러그인을 원격 웹 번들에 포함 |
| `--include-settings-snapshots` | `false` | `--build-remote` | 승인된 `settingsBridge` 플러그인의 초기 스냅샷 포함 |
| `--once` | `false` | `--serve-remote` | 첫 `.user.js` 다운로드 완료 즉시 LAN 서버 종료 |
| `--ttl <seconds>` | `300` | `--serve-remote` | 임시 LAN 서버 자동 종료 제한 시간(초) |

## 개발자 SDK CLI (`extenra-addon` / `ag-addon`)

실행 형식:

```bash
npx @extenra/sdk <command> [dir] [pluginId]
# 로컬 체크아웃에서 실행할 경우:
node packages/sdk/bin/ag-addon.js <command> [dir] [pluginId]
```

| 명령어 | 인자 | 설명 |
| --- | --- | --- |
| `init` | `[dir] [pluginId]` | 기본 `AddonManifest.v3` 플러그인 골격 생성(`addon-manifest.json` + `src/index.js`) |
| `check` | `[dir]` | 매니페스트 스키마, 상대 경로 격리, 심볼릭 링크 차단 및 정적 스크립트 안전성 검사 |
| `dev` | `[dir]` | 개발 모드 검증 실행 |
| `build` | `[dir]` | 검증 후 `dist/`(`addon-manifest.json`, 렌더러 스크립트, `SHA256SUMS.txt`) 생성 |
| `pack` | `[dir]` | 검증 및 무결성 체크섬 포함 배포용 `dist/` 패키지 생성 |

## 호스트 데이터 파일

활성 호스트 프로필 데이터 디렉터리(기본 Antigravity 프로필 기준 `~/.gemini/antigravity/`) 구성:

| 파일 / 디렉터리 | 소유 주체 | 용도 |
| --- | --- | --- |
| `addons.d/<pluginId>.json` | 호스트 CLI | 등록된 플러그인 매니페스트 |
| `trust-policy.json` | 호스트 CLI | `trusted` 플러그인의 SHA-256 신뢰 핀 목록 |
| `trusted-sources.json` | 호스트 CLI / 관리 UI | 신뢰할 수 있는 GitHub 소유자/저장소, 선택적 Ed25519 공개키 및 자동 업데이트 정책 |
| `plugin-sources.json` | 호스트 CLI / 관리 UI | 설치된 플러그인별 연결된 GitHub 소스 및 검증 메타데이터 |
| `update-state.json` | 메인 프로세스(예약 파일) | 호스트·플러그인 업데이트 상태 캐시 및 호스트 재시작 안내 배너 |
| `runtime/<buildSha8>/` | 호스트 CLI | 불변 콘텐츠 주소 기반 스테이징 런타임 파일 |
| `addon-host-loader.js` | 호스트 CLI | 활성 스테이징 런타임을 가리키는 경량 데스크톱 부트스트랩 심 |
| `backups/` | 호스트 CLI | 원본 `.orig` 호스트 번들 및 보관 메타데이터 |
| `host-preferences.json` | 메인 프로세스(예약 파일) | 데스크톱 UI 언어 영구 설정 및 호스트 소유 동적 네트워크 승인 |
| `remote-bridge.json` | 메인 프로세스(예약 파일) | Remote Host Bridge 바인딩 주소·포트·공개 HTTPS URL 및 Bearer 토큰 |
| `remote-preferences.json` | 호스트 관리 UI | 플러그인별 원격 웹 활성화 토글 |
| `remote-dist/` | 호스트 CLI / 관리 UI | 생성된 원격 웹 유저스크립트, 호스트 라이브러리 및 MV3 확장 파일 |

## 주요 오류 코드

| 오류 코드 | 분류 | 의미 |
| --- | --- | --- |
| `ERR_TARGET_LOCKED_APP_RUNNING` | 데스크톱 생명주기 | 대상 데스크톱 앱이 `app.asar` 파일 락을 점유 중 |
| `ERR_ORIG_BUILD_MISMATCH` | 데스크톱 생명주기 | 동일 버전 문자열 내에서 `app.asar` 빌드 해시가 변경됨 |
| `ERR_LEGACY_CONFLICT` | 데스크톱 생명주기 | `--replace-legacy` 없이 비관리 레거시 패치 감지됨 |
| `ERR_TRUST_APPROVAL_REQUIRED` | 신뢰 정책 | `trusted` 플러그인에 일치하는 SHA-256 핀이 없음 |
| `ERR_TRUST_POLICY_READ_FAILED` | 신뢰 정책 | `trust-policy.json` 손상 또는 읽기 실패 |
| `ERR_UNTRUSTED_ASSET_SOURCE` | 신뢰 업데이트 | 저장소 소유자/이름이 `trusted-sources.json`에 허용되지 않음 |
| `ERR_UNTRUSTED_NO_RELEASE` | 신뢰 업데이트 | 엄격 정책에서 비초안 불변 GitHub Release가 필요함 |
| `ERR_ASSET_SIGNATURE_INVALID` | 신뢰 업데이트 | 분리된 Ed25519 서명이 핀닝된 공개키 검증에 실패함 |
| `ERR_UPDATE_DOWNGRADE_BLOCKED` | 신뢰 업데이트 | 후보 버전이 현재 설치된 SemVer와 같거나 낮음 |
| `ERR_ORIGIN_NOT_ALLOWED` | 원격 웹 | 현재 페이지 출처가 프로필 HTTPS 허용 목록에 없음 |
| `ERR_REMOTE_HOST_NOT_CONNECTED` | 원격 브리지 | 데스크톱 브리지 API 호출에 활성 Remote Host Bridge 페어링 필요 |
| `ERR_RESERVED_HOST_EVENT_TOPIC` | 이벤트 버스 | 비호스트 플러그인이 예약된 `host:*` 네임스페이스 발행 시도 |
