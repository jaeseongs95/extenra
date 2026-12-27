# Extenra

[English](README.md) | **한국어**

네이티브 Electron 데스크톱 앱과 크로스 디바이스 원격 웹 브라우저를 위한 벤더 독립적 API-First 애드온 호스트 프레임워크입니다.

[![CI](https://github.com/jaeseongs95/extenra/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jaeseongs95/extenra/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/jaeseongs95/extenra)](https://github.com/jaeseongs95/extenra/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Extenra를 사용하면 하나의 모듈형 `AddonManifest.v4` 플러그인을 데스크톱의 콘텐츠 주소 기반 스테이징 런타임과 PC·모바일 브라우저의 격리된 유저스크립트/MV3 확장에서 동시에 안전하게 실행할 수 있으며, 호스트 앱 자동 업데이트 이후에도 안정적으로 복구됩니다.

```mermaid
flowchart LR
  Plugin["AddonManifest.v4 모듈형 플러그인"] --> Desktop["데스크톱 스테이징 런타임 (World 998)"]
  Plugin --> Remote["원격 웹 호스트 (Userscript / MV3)"]
  Desktop --> Kernel["공유 렌더러 커널 & AddonContextV3"]
  Remote --> Kernel
  Remote -. "선택적 페어링 HTTPS 브리지" .-> Desktop
```

## 주요 기능

- **업데이트 생존 데스크톱 런타임**: 무의존성 런타임을 콘텐츠 주소 기반 `runtime/<buildSha8>/` 경로에 스테이징하고 경량 로더 심(`< 4 KB`), 정확 크기 ASAR 패치, `--reconcile` 자동 복구를 제공합니다.
- **크로스 디바이스 원격 웹 호스트**: 모듈형 애드온을 공개 HTTPS `@require` 유저스크립트, 단일 파일 유저스크립트, LAN QR 전송(`--serve-remote`), 격리된 MV3 확장(`world: "ISOLATED"`)으로 배포하며, 슬롯 기반 closed Shadow DOM 다중 샌드박스 드로어 공존을 제공합니다.
- **API-First 3계층 UI (`AddonManifest.v4` + `AddonContextV3`)**: 렌더러 플러그인을 검증된 다중 파일 CommonJS/JSON 디렉터리(`entry.rendererBundle`)와 결정적 `rendererBundleSha256` 머클 무결성으로 구성하고, 선언적 상태바·패널·툴바 슬롯(Tier 1), 호스트 렌더링 선언적 모달·설정 폼(Tier 2), 보호된 Shadow DOM 표면(Tier 3)을 제공합니다.
- **심층 방어 신뢰 경계**: 명시적 `trusted` / `restricted` 등급, 기본 거부(default-deny) `rendererBundleSha256` 신뢰 피닝, 격리된 렌더러 월드(`World 998`), closed Shadow DOM 격리, 이중 키 SSRF 방어 `net.fetch`를 결합합니다.
- **선택적 원격 호스트 브리지**: 256비트 CSPRNG Bearer 토큰과 셀프 호스팅 HTTPS 종단을 통해 원격 웹 클라이언트를 로컬 데스크톱 네이티브 호스트와 안전하게 페어링하여 `settingsBridge`, `configBridge`, 승인된 루프백 호출을 연동합니다.
- **공식 플러그인 SDK (`@extenra/sdk`)**: `ag-addon`(`extenra-addon`) CLI(`init`, `check`, `build`, `pack`, `dev`), 무의존성 `--from-esm` 정적 ESM→CJS 변환기, 교차 모듈 정적 안전성 분석기, Electron 없이 실행되는 `mountPluginDir()` 단위 테스트 하네스를 제공합니다.

## 사전 요구사항

- **Node.js** `>= 24.0.0` 및 `npm`
- **데스크톱 대상**: Windows, macOS, Linux의 지원되는 Electron 데스크톱 호스트(예: Antigravity Desktop)
- **원격 웹 대상(선택)**: 유저스크립트 관리자(Violentmonkey, Tampermonkey, Safari Userscripts) 또는 Chromium MV3 압축해제 확장을 지원하는 데스크톱·모바일 브라우저

## 설치

저장소를 클론하고 의존성을 설치합니다:

```bash
git clone https://github.com/jaeseongs95/extenra.git
cd extenra
npm ci
```

## 빠른 시작

### 1. CLI 동작 확인 및 호스트 진단

```bash
node ./bin/addon-host.js --version
node ./bin/addon-host.js --doctor
```

`--doctor` 정상 출력 예시(일부 생략):

```json
{
  "ok": true,
  "healthy": true,
  "installedBuildSha8": "05ee8f88"
}
```

### 2. 데스크톱 네이티브 호스트 설치 또는 업그레이드

```bash
node ./bin/addon-host.js --install
```

이후 `app.asar`를 다시 패치하지 않고 Extenra 런타임만 갱신하려면:

```bash
node ./bin/addon-host.js --upgrade
```

### 3. 첫 `AddonManifest.v4` 플러그인 생성 및 검증

```bash
node ./packages/sdk/bin/ag-addon.js init ./my-first-addon my-first-addon
node ./packages/sdk/bin/ag-addon.js check ./my-first-addon
```

원격 웹 호스트 전용 결정적 검증 번들을 확인하려면:

```bash
npm run check:remote
```

## 설정

Extenra는 호스트 상태, 신뢰 승인 목록, 스테이징 런타임을 호스트 앱 번들 외부 경로(기본 프로필 기준 `~/.gemini/antigravity/`)에 보관합니다.

| 항목 | 공식 기준 문서 |
| --- | --- |
| 호스트 CLI 플래그 (`--install`, `--upgrade`, `--reconcile`, `--doctor`, `trust ...`, `--build-remote`) | [CLI 및 설정 레퍼런스](docs/cli-reference.ko.md) |
| 호스트 데이터 파일 (`trust-policy.json`, `remote-bridge.json`, `addon-host-loader.js`) | [CLI 및 설정 레퍼런스](docs/cli-reference.ko.md#호스트-데이터-파일) |
| 플러그인 매니페스트 스키마(`AddonManifest.v4`) 및 `AddonContextV3` API | [AddonManifest.v4 및 API V3 레퍼런스](docs/API_V3.ko.md) |
| 원격 웹 유저스크립트 및 Remote Host Bridge 구성 | [원격 웹 배포 가이드](docs/REMOTE_WEB.ko.md) |

## 보안 모델

Extenra는 일반 UI 확장과 특권 호스트 기능 사이의 경계를 엄격히 분리합니다:

- **명시적 신뢰 등급**: `restricted` 애드온은 표준 UI 슬롯과 선언된 HTTPS 출처에 대해 별도 승인 없이 동작하며, `trusted` 기능(`mainHook`, `settingsBridge`, `configBridge`, `document-transform`, `localLoopback`)은 `trust-policy.json`에 SHA-256 승인이 있어야만 실행됩니다(기본 거부).
- **월드 및 DOM 격리**: 데스크톱 렌더러 스크립트는 Page World `0` 노출 없이 Isolated World `998`에서 실행되며, 내장 애드온 관리자 및 원격 웹 드로어는 closed Shadow DOM과 fail-closed CSS 정제를 적용합니다.
- **`localStorage` 비밀 저장 금지**: 원격 웹 브리지 자격 증명은 격리된 확장·유저스크립트 저장소(`GM_*` 또는 `chrome.storage.local`) 또는 휘발성 메모리에만 보관합니다.

배포 시 보안 권고사항은 [보안 모델 및 신뢰 경계](docs/security-model.ko.md)에서, 비공개 취약점 제보 절차는 [SECURITY.ko.md](SECURITY.ko.md)에서 확인할 수 있습니다.

## 문서

작업 목적별로 정리된 전체 [문서 목차](docs/guide.ko.md)를 참고하세요:

| 문서 | 분류 | 설명 |
| --- | --- | --- |
| [시작하기](docs/getting-started.ko.md) | 튜토리얼 | 호스트 진단부터 첫 모듈형 v4 플러그인 스캐폴딩까지 단계별 실습 |
| [설치 및 운영 가이드](docs/installation-and-operations.ko.md) | 하우투 | 설치, 업그레이드, 업데이트 복구, 신뢰 관리, 브리지 페어링 및 롤백 |
| [원격 웹 배포 가이드](docs/REMOTE_WEB.ko.md) | 하우투 | 공개 HTTPS `@require` 유저스크립트, MV3 확장, LAN QR 전송 및 원격 호스트 브리지 |
| [CLI 및 설정 레퍼런스](docs/cli-reference.ko.md) | 레퍼런스 | 공식 플래그, 파일 경로, SDK CLI 명령 및 오류 코드 |
| [AddonManifest.v4 및 API V3 레퍼런스](docs/API_V3.ko.md) | 레퍼런스 | 모듈형 번들 계약, 3계층 UI API, 역량 제한 네임스페이스 및 `@extenra/sdk` 테스트 하네스 |
| [정적 분석 정책 v1 레퍼런스](docs/analyzer-policy.ko.md) | 레퍼런스 | 버전화된 정적 분석 정책 계약, 규칙 카탈로그, 진단 등급 및 허용 내보내기 MIME 목록 |
| [아키텍처 개요](docs/ARCHITECTURE.ko.md) | 설명 | 헥사고날 포트·어댑터 구조, 스테이징 런타임 및 설계 트레이드오프 |
| [ADR-0002: 다중 파일 모듈형 렌더러 애드온](docs/architecture/decisions/0002-multi-file-modular-renderer-addons.ko.md) | 결정 기록 | `v6.0.0` `AddonManifest.v4` 다중 파일 렌더러 번들 아키텍처 결정 기록 |
| [ADR-0003: 런타임 경계 및 거버넌스 예외 정책](docs/architecture/decisions/0003-runtime-boundary-and-governance-exceptions.ko.md) | 결정 기록 | `node:vm` 전면 제거, 제한된 모듈 로딩, 프로필 플랫폼 의미론, 커밋 이력 보존 및 릴리즈 전 검수 게이트 |
| [ADR-0004: 완전 인터페이스 계약 아키텍처](docs/architecture/decisions/0004-full-interface-contract-v610.ko.md) | 결정 기록 | 런타임·`TestHarnessV1`·`AnalyzerPolicyV1` 3계층 계약, 정적 테스트 적재 및 closed Tier-2 오버레이 |
| [보안 모델 및 신뢰 경계](docs/security-model.ko.md) | 설명 | 격리 계층, 신뢰 피닝, 네트워크 송신 통제 및 안전 배포 지침 |
| [보안 정책](SECURITY.ko.md) | 정책 | 지원 버전 및 비공개 취약점 제보 절차 |
| [릴리즈 노트 아카이브](docs/releases/README.ko.md) | 레퍼런스 | `docs/releases/`에 정리된 버전별 이중언어 릴리즈 변경 이력 |
| [릴리즈](https://github.com/jaeseongs95/extenra/releases) | 다운로드 | 발행된 버전 아카이브, 체크섬 및 GitHub 릴리즈 페이지 |

## 개발

런타임 번들을 빌드하고 전체 검증 스위트(아키텍처 경계, 결정적 빌드, 단위 테스트, Chromium/Electron E2E)를 실행합니다:

```bash
npm run build:runtime
npm run build:remote
npm run test:all
```

## 라이선스

[MIT 라이선스](LICENSE)에 따라 배포됩니다.
