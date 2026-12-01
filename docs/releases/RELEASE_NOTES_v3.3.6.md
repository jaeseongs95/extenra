# Extenra v3.3.6 (2026-11-30)

Delivers major renderer hot-path performance optimizations for CSS validation and DOM observers alongside CI workflow maintenance.

## Highlights
- Optimized owner CSS validation and scoping to linear time, reducing large stylesheet processing time by over 99% in benchmarks.
- Added O(1) mounted fast-paths and streaming self-mutation filters for section-action and Settings UI observers.
- Updated GitHub Actions CI workflows to current Node.js runner versions.

## What's Changed

### Changed
- Unified repeated stylesheet scans into linear-time passes with bounded escape lookahead.
- Added O(1) mounted-group fast-paths and precomputed heading lookup sets to minimize DOM observer overhead.
- Updated CI workflow actions for faster, cleaner Windows and Linux runs.

## Compatibility & Full Changelog
- **Supported Environments**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity Desktop & Remote Web
- **Full Changelog**: https://github.com/jaeseongs95/extenra/compare/v3.3.5...v3.3.6

---

# Extenra v3.3.6 (2026-11-30)

CSS 검증과 DOM 옵저버 등 렌더러 핫패스 성능을 대폭 최적화하고 CI 워크플로를 정비한 릴리즈입니다.

## 핵심 변경사항
- 소유자 CSS 검증 및 스코핑을 선형 시간 알고리즘으로 최적화하여 대용량 스타일시트 처리 시간을 99% 이상 단축했습니다.
- 섹션 액션 및 설정 UI 옵저버에 O(1) 마운트 빠른 경로와 스트리밍 자기 변형 필터를 적용했습니다.
- GitHub Actions CI 워크플로를 최신 Node.js 러너 버전에 맞춰 갱신했습니다.

## 상세 변경 내역

### 개선 및 변경
- 반복 스타일시트 스캔을 선형 시간 단일 패스와 제한된 이스케이프 탐색으로 통합했습니다.
- DOM 옵저버 부하를 최소화하기 위해 O(1) 마운트 빠른 경로와 사전 계산된 헤딩 집합을 도입했습니다.
- Windows 및 Linux CI 실행 안정성을 높이기 위해 워크플로 액션을 갱신했습니다.

## 호환성 및 변경 이력
- **지원 환경**: Windows / macOS / Linux · Node.js `>= 20` · Antigravity 데스크톱 및 원격 웹
- **전체 변경 이력**: https://github.com/jaeseongs95/extenra/compare/v3.3.5...v3.3.6
