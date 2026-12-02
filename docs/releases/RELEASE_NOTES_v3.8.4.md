# Extenra v3.8.4 (2026-12-02)

Follow-up defense-in-depth hardening and code-consolidation release strengthening isolated browser context operations, main-process file path handling, update compatibility evaluation, and `@extenra/sdk` static verification.

## Highlights

- **Shared Main-Process File Safety Consolidation**: Unified main-process configuration, store, and manifest persistence around a shared platform-aware path-validation and atomic write layer.
- **Expanded Isolated Browser Context Guarantees**: Strengthened live-browser isolation across external navigation, clipboard writes, file export/import actions, and user-gesture resolution.
- **Consistent Update Normalization & Channel Checks**: Aligned update compatibility evaluation with manifest normalization and added prerelease channel escalation checks during automated addon updates.
- **Expanded SDK Static Verification**: Improved `ag-addon check` static inspection parity across indirect invocation, template tagging, and object-mapping patterns with clean benign code compatibility.

## Security & Stability

- **Unified Platform Path Verification**: Standardized platform path validation and multi-level parent directory inspection across all main-process configuration readers, preference stores, and durable plugin stores.
- **Resilient Renderer Context I/O**: Isolated renderer I/O primitives for navigation validation, clipboard access, resource lifecycle cleanup on export failures, and file-selection flows inside the host browser runtime.
- **Consistent Upgrade Checks**: Eliminated manifest normalization drift on addon updates and verified prerelease channel transitions require host approval when restricted.
- **Expanded Static Inspection & Live Browser Verification**: Added comprehensive unit coverage and live headless Chromium E2E assertions covering isolated browser runtime paths.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.8.3...v3.8.4

---

# Extenra v3.8.4 (한국어)

배포일: 2026-12-02

격리된 브라우저 컨텍스트 동작, 메인 프로세스 파일 경로 안전성, 업데이트 호환성 평가 및 `@extenra/sdk` 정적 검사를 한층 강화하고 공통 파일 처리 로직을 통합한 보안·품질 개선 릴리즈입니다.

## 핵심 변경사항

- **공통 메인 프로세스 파일 안전성 계층 통합**: 구성 파일·저장소·매니페스트 입출력을 단일 플랫폼 경로 검증 및 원자적 저장 모듈로 통합해 일관성과 유지보수성을 높였습니다.
- **격리된 브라우저 컨텍스트 I/O 보호 강화**: 외부 링크 실행, 클립보드 쓰기, 파일 내보내기·가져오기 및 사용자 제스처 확인 전반에서 실제 브라우저 환경의 격리 보장을 확대했습니다.
- **업데이트 정규화 일관성 및 채널 상승 검증**: 애드온 업데이트 비교 시 정규화 기준을 일치시켜 오탐을 없애고, 안정 채널에서 프리릴리즈 채널로 변경될 때 호스트 승인 정책을 적용하도록 보강했습니다.
- **SDK 정적 검사 일관성 확장**: `ag-addon check`의 간접 호출·태그드 템플릿·객체 매핑 검사 범위를 확대하고 정상 코드 오탐이 없도록 정밀도를 높였습니다.

## 보안 및 안정성 강화

- **통합 플랫폼 경로 검증**: 모든 메인 프로세스 구성 로더와 영구 저장소가 전체 상위 경로 계층 검증 및 플랫폼 경로 사전 차단을 공유하도록 통합했습니다.
- **견고한 렌더러 I/O 수명 주기 관리**: 외부 URL 검증, 클립보드 호출, 내보내기 예외 시 임시 리소스 해제, 파일 선택 흐름을 호스트 런타임 프리미티브 중심으로 격리했습니다.
- **업데이트 경계 비교 정합성 확보**: 기존 매니페스트와 후보 매니페스트 간 정규화 불일치를 해소하고 채널 상승 변경 시 사용자 승인 게이트를 적용했습니다.
- **정적 검사 및 실제 브라우저 회귀 검증 확대**: 단위 테스트와 실제 헤드리스 Chromium E2E 회귀 검증을 추가해 전 경로를 확인했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.8.3...v3.8.4
