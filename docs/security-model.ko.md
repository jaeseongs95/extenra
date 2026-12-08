# 보안 모델 및 신뢰 경계

[English](security-model.md) | **한국어** · [문서 목차](guide.ko.md)

이 문서는 Extenra의 보안 아키텍처, 격리 경계 및 안전한 운영 지침을 설명합니다. 취약점을 비공개로 제보하려면 [보안 정책](../SECURITY.ko.md)을 참고하세요.

## 신뢰 등급

Extenra는 모든 애드온을 두 가지 명시적 신뢰 등급으로 구분합니다:

- **`restricted` (기본값)**: 격리된 렌더러 컨텍스트에서만 실행되며 Tier 1/2/3 UI API, 플러그인 전용 저장소, 정제된 이벤트·서비스 버스 및(선언 시) 허용 목록 기반 공개 HTTPS `net.fetch`만 사용할 수 있습니다. `mainHook`, `settingsBridge`, `configBridge`, `document-transform`, 전역 스타일, `localLoopback`은 사용할 수 없습니다.
- **`trusted`**: `settingsBridge`, `configBridge`, `mainHook`, `document-transform`, `localLoopback` 같은 특권 기능을 요청할 수 있으며, `trust-policy.json`에 호스트 관리자의 명시적 SHA-256 승인이 있어야 실행됩니다(`strictTrustPolicy: true` 기본 거부).

## 핵심 신뢰 경계

### 1. 프로세스 및 월드 격리
- **데스크톱**: 프리로드 브리지는 `session.defaultSession`에만 등록되며 Page World `0`에는 어떠한 바인딩도 노출하지 않습니다. 애드온 렌더러 코드는 2단계 스테이징 핸들 프로토콜을 통해 Isolated World `998`에서 실행되므로 호스트 내부 토큰이 플러그인 스코프에 노출되지 않습니다.
- **메인 프로세스 격리**: 특권 파일 접근, 설정 저장, 루프백 RPC 및 페어링 코드 클립보드 복사는 Electron 메인 프로세스 내부에서만 수행됩니다. `mainHook` 모듈은 동결된 최소 권한 브로커만 전달받으며 제한된 `require()` 정책이 적용됩니다(경계·TOCTOU 보호 장치이며 OS 프로세스 샌드박스는 아님).
- **원격 웹**: 런타임 번들은 격리된 콘텐츠·확장 월드에서 실행되며, 공개 부트스트랩 인터페이스를 단일 실행으로 봉인하고 특권 컨트롤러 핸들을 반환하지 않으며, 특권 유저스크립트 API를 애드온 스코프에서 격리하고 동적 등록 애드온에 `restricted` 기본값을 강제합니다.

### 2. UI 및 관리자 제어 격리
- **데스크톱 애드온 관리 UI**: closed Shadow DOM 내부에 렌더링되며, 모든 관리자 조작에서 실제 사용자 입력을 검증하고, 렌더러 상태 스냅샷에서 평문 브리지 시크릿을 제외하며, 페어링 코드 복사를 메인 프로세스 전용 IPC로 처리합니다.
- **원격 호스트 드로어**: 유저스크립트와 MV3 확장 빌드 모두에서 기본 closed Shadow DOM을 사용해 페이지 스크립트가 브리지 페어링 입력값을 읽지 못하도록 차단하며, 비민감 카드의 다중 애드온 통합 표시는 슬롯 기반 투영으로 지원합니다.
- **애드온 UI 및 CSS**: 애드온 슬롯은 기본 Shadow DOM 컨테이너(`AddonManifest.v3`)에 마운트되며, 이스케이프 디코딩 기반 CSS 정제, 엄격한 `@`-규칙 허용 목록 및 제거 불가 Tier-2 출처 배지를 적용합니다.

### 3. 무결성 및 공급망 보장
- **기본 거부 SHA-256 핀닝**: `trusted` 플러그인은 실행 전 `trust-policy.json`과 정확한 SHA-256 해시가 일치해야 하며, 번들이 변경되면 `extenra trust approve <pluginId>`로 재승인하기 전까지 실행이 차단됩니다.
- **패키징 경로 격리**: `@extenra/sdk`는 상대 POSIX 경로 격리와 심볼릭 링크(미해결 링크 포함) 차단을 강제하고, 패키징 전 AST 기반 정적 스크립트 안전성 검사를 수행합니다.
- **원자적 호스트 쓰기**: 설정·신뢰 정책·백업 파일은 배타적 파일 락 아래 원자적으로 기록되며, 예약된 호스트 파일명은 플러그인 브리지 접근에서 보호됩니다.

### 4. 저장소 및 자격증명 격리
- **MV3 브라우저 확장**: Remote Host Bridge 연결 자격증명과 허용 목록을 페이지 공유 저장소가 아닌 격리된 `chrome.storage.local`에 저장하며, 격리 저장소가 없는 환경에서는 안전한 임시 메모리로 폴백합니다.
- **Remote Host Bridge**: 기본 비활성화 상태이며 `127.0.0.1`에 바인딩되고, 예약 파일 `remote-bridge.json`의 256-bit CSPRNG Bearer 토큰 인증과 엄격한 `Origin` CORS 허용 목록으로 보호됩니다.

### 5. 네트워크 송신, 구조화 진단 및 호스트 설정 경계
- **공개 HTTPS (`permissions.net.httpsHosts`) 및 업데이터**: 엄격한 사전 URL 구문 게이트를 적용해 공개 FQDN만 허용하고 브라우저 자격증명을 생략하며, 최대 3홉 수동 리다이렉트마다 허용 목록 재검증 및 교차 출처 민감 헤더 제거를 수행합니다. 데스크톱에서는 GitHub 릴리즈 설치기 및 호스트·플러그인 업데이터를 포함해 사전 DNS 조회로 사설·루프백·링크로컬·IMDS 및 IPv4 내장 IPv6 대역을 차단하고 조회 IP + TLS SNI로 고정 연결합니다.
- **로컬 루프백 (`permissions.net.localLoopback`)**: 명시적 포트 허용 목록을 선언한 `trusted` 플러그인에 한정하며 `127.0.0.1` 정규화, 리다이렉트 0회, 예약 파일 `host-preferences.json`의 호스트 소유 동적 승인을 적용합니다.
- **구조화 Fail-Closed 진단 경계**: 호스트 IPC와 Remote Host Bridge 오류 응답은 내부 원시 예외 메시지나 미정제 원격 오류 본문을 되돌려주지 않고, 폐쇄형 허용 목록 진단 코드와 안전 요약만 전달합니다.
- **선언적 설정·환경설정 브리지 (`ctx.configBridge`, `ctx.settingsBridge`)**: 명명된 스코프 경로 격리, 무추적 정규 파일·하드링크 차단, CAS 동시성 검증, 백업 순환, 데스크톱 전용 손상 설정 복구(Remote Host Bridge 원문 비노출), 기본 거부 평문 시크릿 저장 차단(`settingsBridge.rejectSecrets` 기본값 `true`) 및 액션별 읽기/쓰기 권한 교집합을 강제합니다.

## 안전한 운영 지침

1. **Remote Host Bridge 루프백 유지**: `127.0.0.1` 바인딩을 유지하고, 모바일·외부 네트워크 접속 시에는 Caddy, Cloudflare Tunnel, Tailscale Funnel 등 외부 HTTPS 종단을 사용하세요. 평문 HTTP를 공용 네트워크에 노출하지 마세요.
2. **원격 호스트 라이브러리 SHA-256 고정**: 모듈형 `@require` 유저스크립트 작성 시 부동 주소 대신 특정 릴리즈 URL과 `#sha256=<해시>`를 함께 고정하세요.
3. **신뢰 승인 전 번들 검토**: `extenra trust approve <pluginId>` 실행 전 플러그인 소스와 해시를 확인하세요.
4. **지원 버전 유지**: 보안 강화 릴리즈가 발행되면 신속히 업그레이드하세요. 지원 버전 라인은 [보안 정책](../SECURITY.ko.md)에서 확인할 수 있습니다.
