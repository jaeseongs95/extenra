# 문서 목차

[English](guide.md) | **한국어** · [README](../README.ko.md)

이 목차는 목적에 맞는 문서를 바로 찾을 수 있도록 Extenra 문서를 Diátaxis 4분면(튜토리얼, 실전 가이드, 기술 레퍼런스, 아키텍처 해설)으로 분류해 안내합니다.

## 튜토리얼 (따라 하며 배우기)

- [시작하기](getting-started.ko.md) — Extenra 설치, 상태 진단 확인 및 `@extenra/sdk`로 첫 모듈형 `AddonManifest.v4` 플러그인을 만들고 검증하는 단계별 실습.

## 실전 가이드 (특정 과업 해결)

- [설치 및 운영 가이드](installation-and-operations.ko.md) — 데스크톱 설치·업그레이드, 앱 자동 업데이트 후 복구(`--reconcile`), SHA-256 신뢰 승인 관리, Remote Host Bridge 페어링 및 롤백 절차.
- [원격 웹 배포 가이드](REMOTE_WEB.ko.md) — 모바일·데스크톱 브라우저용 원격 웹 유저스크립트, 모듈형 `@require` 애드온, MV3 확장 및 LAN QR 전송 절차.

## 레퍼런스 (정확한 기술 명세)

- [CLI 및 설정 레퍼런스](cli-reference.ko.md) — `extenra`(`addon-host`) 및 `@extenra/sdk`(`extenra-addon`)의 전체 명령·업데이트 및 신뢰 소스 관리 옵션, 설정 파일 경로 및 주요 오류 코드 정본.
- [AddonManifest.v4 & `AddonContextV3` API 레퍼런스](API_V3.ko.md) — 모듈형 번들 계약, 3-Tier UI API, `ctx.updates`, 권한 게이팅 네임스페이스(`net.fetch`, `configBridge`, `dom`) 및 `@extenra/sdk` 테스트 하네스 명세.
- [정적 분석기 정책 v1](analyzer-policy.ko.md) — 버전화 `AnalyzerPolicyV1` 규칙 카탈로그, MIME 허용 목록, CLI 옵션 및 구조화 `diagnostics[]` 명세.
- [테스트 케이스 목록](TEST_CASES.ko.md) — 계약 검증, 런타임 격리, 브라우저/Electron 종단 간 검증 매트릭스.
- [릴리즈 노트 아카이브](releases/README.ko.md) — 버전별 이중언어 릴리즈 변경 이력, 업그레이드 안내 및 호환성 요약.

## 개념 및 아키텍처 (설계 배경 이해)

- [아키텍처 개요](ARCHITECTURE.ko.md) — 헥사고날(포트·어댑터) 구조, 스테이징 런타임 생명주기, Electron·원격 웹 어댑터 구성 및 설계 트레이드오프.
- [ADR-0002: 다중 파일 모듈형 렌더러 애드온](architecture/decisions/0002-multi-file-modular-renderer-addons.ko.md) — `v6.0.0` `AddonManifest.v4` 다중 파일 렌더러 번들 아키텍처 결정 기록.
- [ADR-0003: 런타임 경계 및 거버넌스 예외 정책](architecture/decisions/0003-runtime-boundary-and-governance-exceptions.ko.md) — `node:vm` 전면 제거, `createRequire` 단일 파일 허용, OS 프로필 격리, Git 이력 보존 및 독립 릴리즈 게이트 정책 기록.
- [ADR-0004: 완전 인터페이스 계약 아키텍처](architecture/decisions/0004-full-interface-contract-v610.ko.md) — 런타임·`TestHarnessV1`·`AnalyzerPolicyV1` 3계층 계약, 정적 테스트 호스트 적재 및 Tier-2 오버레이 캡슐화 결정 기록.
- [보안 모델 및 신뢰 경계](security-model.ko.md) — 프로세스·월드 격리, closed Shadow DOM 경계, 기본 거부 SHA-256 신뢰 핀닝, 네트워크·설정 브리지 통제 및 안전한 운영 지침.
- [보안 정책](../SECURITY.ko.md) — 보안 지원 버전 범위 및 비공개 취약점 제보 절차.
