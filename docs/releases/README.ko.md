# 릴리즈 노트 아카이브

[English](README.md) | **한국어** · [문서 목차](../guide.ko.md)

이 문서는 Extenra의 공식 릴리즈 노트를 최신순으로 정리한 레퍼런스 색인입니다. 각 버전 문서는 영문·한글 상세 변경 내역, 호환성 안내 및 검증 정보를 함께 제공합니다.

| 버전 | 배포일 | 핵심 요약 |
| --- | --- | --- |
| [v6.1.1](RELEASE_NOTES_v6.1.1.md) | 2026-12-29 | 매니페스트 봉인 사전 검증 호스트 AST 해시 및 정적 분석기 최적화로 원격 웹 번들 재빌드 고속화(애드온 포함 약 66%·호스트 단독 약 90% 단축), 다중 파일 애드온 재빌드 오탐 차단 수정, 원격 웹 부트스트래퍼 SVG 태그 정적 허용 목록 명시 및 공식 테스트 메타데이터 어댑터 정렬 |
| [v6.1.0](RELEASE_NOTES_v6.1.0.md) | 2026-12-27 | 완전 인터페이스 계약(`TestHarnessV1` 공개 닫힌 Shadow DOM 테스트 API·`AnalyzerPolicyV1` 버전화 `EXA-*` 정적 분석 계약), 신뢰 철회 즉시 회수, 파일시스템·렌더러·원격 웹 심층 격리 강화 및 실브라우저 Chromium UI/UX·WCAG AA 접근성 검증 |
| [v6.0.4](RELEASE_NOTES_v6.0.4.md) | 2026-12-16 | 인앱 호스트 자가 업데이트 호환 완결(구형 로더 심 `*Port`→`*BaseUrl` 루프백 HTTP/HTTPS 자동 탐지, 스테이징 런타임 내장 무의존 `dist/runtime/tools/build-remote-cli.cjs`, 분석 2.2배 고속화) 및 `@extenra/host` npm 타르볼 `acorn.cjs` 패키징 수정(미발행 태그 `v6.0.3` 대체) |
| [v6.0.3](RELEASE_NOTES_v6.0.3.md) | 2026-12-16 | npm 배포 전 `@extenra/host` 타르볼 패키징 보완으로 `v6.0.4`에 대체된 미발행 태그 |
| [v6.0.2](RELEASE_NOTES_v6.0.2.md) | 2026-12-16 | 호스트 쓰기 후 ConnectRPC 동적 HTTP/HTTPS 루프백 `baseUrlFns` 지원(Antigravity `v2.41.1+` HTTP Language Server 호환), `WINDOW_ORIGIN` 정렬, SemVer 기반 플러그인 업데이트 stale 캐시 보정 및 인앱 원격 웹 번들 재빌드 고속화·안정화 |
| [v6.0.1](RELEASE_NOTES_v6.0.1.md) | 2026-12-16 | `6.0.x` 보안·동시성·정적 분석 강화 패치: 교차 모듈 정적 분석 정확도·수렴성 개선, 공유 월드 렌더러 및 원격 웹 격리 강화, 메인 런타임 비동기 I/O·원자적 백업/재시도 일관성 개선 및 `v6.0.1` 1-Click 허브 SRI·릴리즈 자산 동기화 |
| [v6.0.0](RELEASE_NOTES_v6.0.0.md) | 2026-12-15 | `AddonManifest.v4` 단독 메이저 릴리즈: 다중 파일 모듈러 CJS 렌더러 번들, `@extenra/sdk` 교차 모듈 정적 그래프 분석·`--from-esm`, 비동기 메인 런타임 I/O, 단일 경계 호스트 프로필 및 `5.x` 지원 종료(EOL) 전환 |
| [v5.0.1](RELEASE_NOTES_v5.0.1.md) | 2026-12-14 | `5.x` 최종 릴리즈(지원 종료·치명적 보안 결함만 예외 수정): 심층 방어 보안 강화, 순수 Node 24 원자적 잠금, 100배 빨라진 건전 `@extenra/sdk` 정적 분석기, `@electron/asar` `^4.3.4`, 1-Click 허브 SRI·릴리즈 에셋 1:1 일치 및 SDK·문서 완전 동기화 |
| [v5.0.0](RELEASE_NOTES_v5.0.0.md) | 2026-12-08 | 메이저 레거시 호환성 일괄 제거: `AddonManifest.v3` 전용 런타임, `@extenra/sdk` 자립형 Acorn AST 파서 통합, `settingsBridge.rejectSecrets` 기본 거부, null 프로토타입 `sanitizeNetHeaders()` 및 v1/v2 어댑터·북마클릿·V1 ASAR 마이그레이션 제거 |
| [v4.1.0](RELEASE_NOTES_v4.1.0.md) | 2026-12-08 | 구조화 Fail-Closed 호스트 진단(`diagnostic`·`ctx.security.sanitizeError()`), `settingsBridge.rejectSecrets` 옵트인, 사전 URL 구문 게이트 및 DNS IP 고정 업데이터, 엄격 SemVer 2.0.0 Node 24 가드 및 `@extenra/sdk` 자립 패키징 |
| [v4.0.1](RELEASE_NOTES_v4.0.1.md) | 2026-12-07 | 격리 월드·원격 웹 원시 참조 격리, 호스트 자체 속성 조회 강화, fail-fast Node 24 CLI 가드, `@extenra/sdk` 정적 검증·폴백 파서 고도화 및 JSDoc·SDK 타입 계약 완전 정렬 |
| [v4.0.0](RELEASE_NOTES_v4.0.0.md) | 2026-12-07 | 최소 지원 Node.js 버전을 `>= 24.0.0`으로 상향하고 fail-fast CLI 가드를 도입했으며, 코어·런타임·SDK·빌드 스크립트를 Node 24 네이티브 API로 현대화하고 JSDoc 타입 계약 문서화를 추가 |
| [v3.10.3](RELEASE_NOTES_v3.10.3.md) | 2026-12-07 | 데스크톱 호스트·SDK 플러그인 디렉터리 경로 격리 강화, 선형 시간 정규식 안전성, 문맥 민감 ES2023+ 폴백 파서·단일 정적 검증 건전성 고도화, 퀵스타트 경로 정렬 및 결정적 E2E 동기화 |
| [v3.10.2](RELEASE_NOTES_v3.10.2.md) | 2026-12-06 | 루프백 포트 임대 파일 트랜잭션 보상 롤백, 메인 프로세스·SDK 디렉터리 경로 격리 강화 및 Acorn·무의존성 폴백 단일 ES2023+ ESTree 정적 검증 통합 |
| [v3.10.1](RELEASE_NOTES_v3.10.1.md) | 2026-12-06 | 인플레이스 플러그인 업데이트 스테이징을 `plugins/` 외부로 격리해 `config.json` 자동 비활성화를 방지하고, 비활성 애드온 사유 표시 및 `AddonManifest.v3` 브리지 배지 폴백 보정 |
| [v3.10.0](RELEASE_NOTES_v3.10.0.md) | 2026-12-06 | 데스크톱 IPC, 경량 로더 심, Remote Host Bridge 및 `@extenra/sdk` 테스트 호스트 전반에 단일 MCP 서버 강제 갱신 선언형 스코프 액션(`refresh-server`) 추가 |
| [v3.9.8](RELEASE_NOTES_v3.9.8.md) | 2026-12-06 | 포트 할당 사전 스냅샷 보존 및 fail-closed 강화, 업데이트 매니저 비동기 폐기 동기화, `@extenra/sdk` 어휘 스코프·모드 일관성 확장, 조건 기반 E2E 동기화 및 단위 테스트 임시 잔류 0건 달성 |
| [v3.9.7](RELEASE_NOTES_v3.9.7.md) | 2026-12-03 | 메인 훅·렌더러·포트 할당기 사전 경로 격리 완성, 격리 월드 UI 런타임 보호 강화, 축소 번들 호환 스코프 격리 기반 `@extenra/sdk` 스캐너 고도화 및 모바일 오버레이 경계 보정 |
| [v3.9.6](RELEASE_NOTES_v3.9.6.md) | 2026-12-03 | 원자적 쓰기 오류 복구·원격 브리지 조상 경로 검증·`@extenra/sdk` 분기 인식 정적 스캐너 일관성·저장소 TTL 직렬화 및 레퍼런스 문서 한국어 대응 완성 |
| [v3.9.5](RELEASE_NOTES_v3.9.5.md) | 2026-12-02 | 전체 경로·격리 월드 보안 경계 완성, 저장소·포트 원자적 보상 롤백, 메인·렌더러 메타/옵저버 최적화 및 `@extenra/sdk` 스캐너·워크플로 일관성 강화 |
| [v3.9.4](RELEASE_NOTES_v3.9.4.md) | 2026-12-02 | 메인 프로세스 서비스·업데이터 전체 경로 무추적 격리, 격리 월드 네트워크 옵션 보호, 포트 임대 영속화 실패 롤백 및 SDK 정적 검사·테스트 호스트 일관성 강화 |
| [v3.9.3](RELEASE_NOTES_v3.9.3.md) | 2026-12-02 | 메시지 로딩 및 스트리밍 중 호스트 설정·섹션 액션·원격 웹 옵저버가 대화 영역 DOM을 스캔하거나 변경하지 않도록 대화 뷰 격리 강화 |
| [v3.9.2](RELEASE_NOTES_v3.9.2.md) | 2026-12-02 | 루프백 포트 할당기 무결성, 원격 웹 포트 위임, 전체 상위 경로 격리, 격리 월드 안전성, 긴 Windows 경로 로더 심 경량화 및 SDK 정적 검사 일관성 강화 |
| [v3.9.1](RELEASE_NOTES_v3.9.1.md) | 2026-12-02 | 브라우저 확장 프로그램의 원격 웹 번들 자동 업데이트를 위한 `OPTIONS` 프리플라이트 및 CORS 응답 헤더 지원 |
| [v3.9.0](RELEASE_NOTES_v3.9.0.md) | 2026-12-02 | 호스트 소유 동적 루프백 포트 할당 계층, `ctx.net` 및 `broker.ports` API, 임대 단위 헤더 인증, 원격 웹 읽기 전용 포트 조회 및 `@extenra/sdk` 패리티 |
| [v3.8.4](RELEASE_NOTES_v3.8.4.md) | 2026-12-02 | 공통 메인 프로세스 파일 안전성 통합, 라이브 브라우저 I/O 격리 강화, 업데이트 정규화·채널 상승 검증 및 SDK 정적 검사 일관성 확장 |
| [v3.8.3](RELEASE_NOTES_v3.8.3.md) | 2026-12-02 | 라이브 브라우저 내보내기·제스처 격리 보강, 매니페스트 호환/격리/슬롯 경계 검사 확대, 호스트 구성 상위 경로 검증 및 SDK 정적 검사 확장 |
| [v3.8.2](RELEASE_NOTES_v3.8.2.md) | 2026-12-02 | 신뢰 애드온 업데이트 승인 게이트·매니페스트 권한 검사·렌더러 I/O 검증·정규 파일/락 보호·SDK 정적 검사 및 긴 Windows 경로 로더 심 압축 강화 |
| [v3.8.1](RELEASE_NOTES_v3.8.1.md) | 2026-12-02 | 호스트 재시작·CLI 업그레이드 완료 후 잔류하던 이전 버전 재시작 대기 배너 및 오래된 업데이트 가능 상태 자동 정리 |
| [v3.8.0](RELEASE_NOTES_v3.8.0.md) | 2026-12-02 | 모바일 우선 Remote Web UX, 데스크톱·모바일 기본 설정 진입 통합, 호스트 브리지 자동 업데이트 번들 배포, 모바일 모달 뷰포트 맞춤 및 드로어 전체 한글화 |
| [v3.7.4](RELEASE_NOTES_v3.7.4.md) | 2026-12-01 | 데스크톱 애드온 관리 화면 신뢰 승인·해제 및 재렌더링 시 스크롤 위치 보존 및 뷰포트 앵커 보정 |
| [v3.7.3](RELEASE_NOTES_v3.7.3.md) | 2026-12-01 | 프로세스 간 플러그인 동기화 잠금, 호스트 런타임 원자적 백업·롤백 및 폴백 초기 `data/` 복사 일관성 수정 |
| [v3.7.2](RELEASE_NOTES_v3.7.2.md) | 2026-12-01 | 플러그인 자체 업데이트 정책·메인 프로세스 신뢰 승인·체크섬 무결성·파일 내보내기·CI 워크플로·SDK 정적 검사 보안 강화 |
| [v3.7.1](RELEASE_NOTES_v3.7.1.md) | 2026-12-01 | Windows 파일 시스템 잠금(`ENOTEMPTY`/`EBUSY`)에 대응하는 원자적 플러그인 디렉터리 교체 및 재시도 정리 |
| [v3.7.0](RELEASE_NOTES_v3.7.0.md) | 2026-12-01 | 신뢰 자산 검증 기반 호스트 자체 업데이터, 플러그인 자동 업데이트, `ctx.updates` API 및 엄격 GitHub 설치 검증 |
| [v3.6.0](RELEASE_NOTES_v3.6.0.md) | 2026-12-01 | 데스크톱 애드온 관리 화면 내 신뢰 승인·해제 UI 및 의존성 없는 GitHub 저장소 설치 기능 |
| [v3.5.0](RELEASE_NOTES_v3.5.0.md) | 2026-12-01 | `AddonContextV3` API 확장(`configBridge` 백업, `AbortSignal`, 호스트 브리지 상태, 공통 유틸리티) |
| [v3.4.0](RELEASE_NOTES_v3.4.0.md) | 2026-12-01 | 호스트 파일 기반 영구 `ctx.storage` 저장소 및 `ctx.settingsBridge` 단축 별칭(`.get()`, `.onChange()`, `.save()`) |
| [v3.3.15](RELEASE_NOTES_v3.3.15.md) | 2026-12-01 | 심층 방어 런타임 강화, 설정 관리 UI 보호 및 이중언어 기술 문서·릴리즈 노트 표준화 |
| [v3.3.14](RELEASE_NOTES_v3.3.14.md) | 2026-11-30 | 데스크톱 애드온 관리자, 원격 웹 런타임 및 `@extenra/sdk` 검사 계층 격리 강화 |
| [v3.3.13](RELEASE_NOTES_v3.3.13.md) | 2026-11-30 | 데스크톱 애드온 관리자, MV3 확장 저장소, 네트워크 정책 및 SDK CLI 경계 격리 강화 |
| [v3.3.12](RELEASE_NOTES_v3.3.12.md) | 2026-11-30 | 선언형 메인 프로세스 스코프 액션(`ctx.configBridge.invokeAction()`) 및 OAuth 인증 흐름 지원 |
| [v3.3.11](RELEASE_NOTES_v3.3.11.md) | 2026-11-30 | 설정 저장 직후 호스트 MCP 목록 즉시 갱신 RPC 및 수동 `ctx.configBridge.refresh()` API 추가 |
| [v3.3.10](RELEASE_NOTES_v3.3.10.md) | 2026-11-30 | 렌더러 비동기 실행 격리 강화, 무의존성 매니페스트 스키마 검증기 및 E2E 검증 확대 |
| [v3.3.9](RELEASE_NOTES_v3.3.9.md) | 2026-11-30 | 데스크톱 런타임, 원격 웹 어댑터, CLI 및 빌드 스크립트 크로스 플랫폼 자동 검증 확대 |
| [v3.3.8](RELEASE_NOTES_v3.3.8.md) | 2026-11-30 | 데스크톱 호스트 UI 언어 설정 영구 저장 및 멀티 윈도우 실시간 동기화 |
| [v3.3.7](RELEASE_NOTES_v3.3.7.md) | 2026-11-30 | 데스크톱·원격 웹 비동기 런타임 격리 강화 및 시작 시 복구 안정화 |
| [v3.3.6](RELEASE_NOTES_v3.3.6.md) | 2026-11-30 | CSS 검증 및 DOM 옵저버 핫 패스 성능 최적화 및 CI 워크플로 정비 |
| [v3.3.5](RELEASE_NOTES_v3.3.5.md) | 2026-11-30 | 반복 옵저버 갱신 시 섹션 액션 버튼 클릭 유실 수정 및 크로스 플랫폼 CI 확대 |
| [v3.3.4](RELEASE_NOTES_v3.3.4.md) | 2026-11-27 | 데스크톱 인라인 설정 페이지 헤더의 언어 전환 버튼·닫기 버튼 여백 겹침 수정 |
| [v3.3.3](RELEASE_NOTES_v3.3.3.md) | 2026-11-27 | 암호화 난수 토큰 생성, 선형 시간 입력 파싱, 결정적 정렬 및 비동기 안정성 강화 |
| [v3.3.2](RELEASE_NOTES_v3.3.2.md) | 2026-11-27 | 설정 페이지 공통 `[한국어 \| EN]` 언어 전환 스위치 및 동적 제목 API(`getTitle`, `setTitle`) 추가 |
| [v3.3.1](RELEASE_NOTES_v3.3.1.md) | 2026-11-26 | 로더 심의 `uiSectionTargets` 직렬화 수정 및 Customizations 섹션 액션 DOM 매칭 개선 |
| [v3.3.0](RELEASE_NOTES_v3.3.0.md) | 2026-11-26 | OS 암호화 `ctx.secrets` 금고 API 및 `ctx.net.fetch` 호스트 측 `secretHeaders` 주입 지원 |
| [v3.2.1](RELEASE_NOTES_v3.2.1.md) | 2026-11-26 | Tier-1 토스트 알림·Tier-2 선언형 모달 UI 다듬기 및 블러 백드롭 스크림 추가 |
| [v3.2.0](RELEASE_NOTES_v3.2.0.md) | 2026-11-26 | 프레임워크·SDK 이름을 **Extenra**(`extenra`, `@extenra/sdk`)로 정식 리브랜딩(기존 호환성 유지) |
| [v3.1.1](RELEASE_NOTES_v3.1.1.md) | 2026-11-26 | Remote Host Bridge PNA(Private Network Access) 프리플라이트 헤더 지원 및 HTTPS 배포 가이드 |
| [v3.1.0](RELEASE_NOTES_v3.1.0.md) | 2026-11-26 | 통합 Remote Host Bridge 페어링 도입(원격 웹에서 `settingsBridge`·`configBridge`·로컬 루프백 연동) |
| [v3.0.4](RELEASE_NOTES_v3.0.4.md) | 2026-11-26 | 모달 뷰포트 높이 클램핑, 긴 선언형 다이얼로그 내부 스크롤 및 동적 리사이즈 중앙 정렬 수정 |
| [v3.0.3](RELEASE_NOTES_v3.0.3.md) | 2026-11-26 | `ctx.ui.registerSettingsPage` 플러그인을 데스크톱 설정 우측 패널에 인라인 렌더링 |
| [v3.0.2](RELEASE_NOTES_v3.0.2.md) | 2026-11-26 | 데스크톱 미선언 폴백 상태바 억제, 원격 웹 상태바 위치 고정 및 다크·라이트 테마 자동 감지 개선 |
| [v3.0.1](RELEASE_NOTES_v3.0.1.md) | 2026-11-26 | `AddonContextV3` 권한 게이팅 보완, 설정 사이드바 통합 및 원격 웹 HTTPS 사용자 동의 추가 |
| [v2.5.0](RELEASE_NOTES_v2.5.0.md) | 2026-11-24 | 내장 데스크톱 설정 애드온 관리자 UI 및 플러그인별 원격 웹 활성화 영구 토글 추가 |
| [v2.4.0](RELEASE_NOTES_v2.4.0.md) | 2026-11-24 | 뷰포트 인식 오버레이 배치를 위한 벤더 중립 표면 영역·중심 좌표 API 도입 |
| [v2.3.0](RELEASE_NOTES_v2.3.0.md) | 2026-11-24 | 전송 계층 중립 `HostBridgePort` 기반 통합 원격 웹 호스트(`antigravity-remote-web`) 도입 |
| [v2.2.0](RELEASE_NOTES_v2.2.0.md) | 2026-11-23 | `trusted` 플러그인용 양방향 `settingsBridge.saveSettings()` 영구 저장 및 중앙 모달 포털 배치 |
| [v2.1.0](RELEASE_NOTES_v2.1.0.md) | 2026-11-23 | 호스트 번들 재패치 없이 동작하는 단방향 선언형 `settingsBridge` 파일 브리지 도입 |
| [v2.0.0](RELEASE_NOTES_v2.0.0.md) | 2026-11-23 | 무의존성 콘텐츠 주소 기반 스테이징 런타임, Isolated World `998`, closed Shadow DOM 및 SHA-256 피닝 |

배포 바이너리 및 체크섬 다운로드는 [GitHub Releases](https://github.com/jaeseongs95/extenra/releases)에서 확인할 수 있습니다.
