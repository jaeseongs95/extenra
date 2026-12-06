# Extenra v3.9.7 (2026-12-03)

Patch release strengthening fail-closed filesystem confinement across main-process loading and loopback port persistence, hardening isolated-world UI runtime stability, introducing scoped static analysis in `@extenra/sdk` so minified addon bundles verify without false positives, and stabilizing responsive overlay placement across platforms.

## Security

- **Main-Process Filesystem Confinement & Rollback**: Strengthened consistent fail-closed path, ancestor-directory, and link confinement across main-process addon loading, renderer script loading, and loopback port persistence with full memory and disk rollback on storage errors.
- **Isolated-World Runtime Hardening**: Hardened isolated-world UI batching operations for stronger resilience against host-page environment interference.
- **Scoped Static Analysis & Mode Parity (`@extenra/sdk`)**: Expanded lexical scope isolation and analysis consistency between Acorn AST and zero-dependency fallback modes in `@extenra/sdk` so minified addon bundles verify cleanly without weakening static safety checks.
- **Security Policy**: Supported security updates apply to the `3.9.x` release line ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.7/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.7/SECURITY.ko.md)).

## Highlights

- **Zero False Positives on Minified Addon Bundles**: Per-function scope isolation and parameter shadowing in `@extenra/sdk` prevent short minified parameter names from colliding across unrelated functions while preserving static safety verification.
- **Deterministic Responsive Modal Placement**: Hardened viewport boundary rounding and added immediate post-layout convergence in overlay placement so tall dialogs stay cleanly inside mobile viewport insets across Windows and Linux.
- **Documentation & Test Hygiene**: Synchronized isolated E2E test paths across English and Korean test-case documentation, tightened cross-platform symlink subtest skip reporting, and added explicit temporary artifact cleanup in update-survival handoff tests.

## Fixed

- **Static Scanner Compatibility**: Resolved false positives on minified addon bundles where callback parameters shared short names with string literals in separate functions, and improved bracket-expression classification in fallback analysis.
- **Overlay Viewport Fit**: Prevented bottom-edge overflow when dynamic modal content expands immediately after mount on compact mobile viewports.
- **Reference Documentation**: Corrected the isolated runtime E2E script path in both English and Korean test-case reference tables.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Restart the desktop host application after upgrading, then rebuild connected Remote Web bundles:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.6...v3.9.7

---

# Extenra v3.9.7 (한국어)

배포일: 2026-12-03

메인 프로세스 로딩 및 루프백 포트 영속화의 fail-closed 파일시스템 격리를 강화하고, 격리 월드 UI 런타임 안정성을 보강했으며, 축소 번들 오탐을 제거하는 스코프 격리 정적 분석을 `@extenra/sdk`에 도입하고 플랫폼 전반의 반응형 오버레이 경계 배치를 안정화한 패치 릴리즈입니다.

## 보안 강화

- **메인 프로세스 파일시스템 격리 및 롤백 강화**: 메인 프로세스 애드온 로딩, 렌더러 스크립트 로딩, 루프백 포트 영속화 전반에 일관된 fail-closed 경로·조상 디렉터리·링크 격리와 저장소 오류 시 메모리·디스크 롤백 보장을 강화했습니다.
- **격리 월드 런타임 보호 강화**: 격리 월드의 UI 배치 처리 연산을 보강하여 호스트 페이지 환경 간섭에 대한 내성을 강화했습니다.
- **스코프 격리 정적 분석 및 모드 일관성 강화 (`@extenra/sdk`)**: `@extenra/sdk`의 Acorn AST와 무의존성 폴백 모드 전반에서 어휘 스코프 격리와 분석 일관성을 확장하여, 정적 안전 검사를 유지하면서 축소 애드온 번들이 오탐 없이 검증되도록 개선했습니다.
- **보안 정책**: `3.9.x` 릴리즈 라인에 보안 업데이트가 제공됩니다 ([SECURITY.md](https://github.com/jaeseongs95/extenra/blob/v3.9.7/SECURITY.md) / [SECURITY.ko.md](https://github.com/jaeseongs95/extenra/blob/v3.9.7/SECURITY.ko.md)).

## 핵심 변경사항

- **축소 애드온 번들 오탐 제거**: `@extenra/sdk`에 함수 스코프 격리 및 매개변수 섀도잉을 적용해 축소 번들의 짧은 매개변수 이름이 무관한 함수의 문자열과 충돌하는 오탐을 없애면서도 정적 안전 검증을 유지합니다.
- **반응형 모달 뷰포트 배치 안정화**: 오버레이 배치 엔진의 상·하단 경계 반올림을 보강하고 레이아웃 반영 직후 재수렴 단계를 추가해 모바일 뷰포트에서 긴 모달이 하단 여백을 넘지 않도록 보장합니다.
- **문서 및 테스트 정비**: 영·한 테스트 케이스 문서의 격리 E2E 경로를 실제 파일 위치와 동기화하고, 크로스 플랫폼 심볼릭 링크 하위 테스트의 명시적 건너뜀 기록과 업데이트 생존 핸드오프 테스트의 임시 산출물 정리를 보강했습니다.

## 버그 수정

- **정적 스캐너 호환성 수정**: 다른 함수 스코프의 문자열 리터럴과 짧은 매개변수 이름이 겹칠 때 정상 축소 애드온 번들이 거부되던 오탐과 폴백 분석의 대괄호 표현식 분류 문제를 수정했습니다.
- **모바일 오버레이 하단 경계 수정**: 마운트 직후 모달 본문이 확장될 때 소형 뷰포트 하단 여백을 미세하게 초과할 수 있던 배치 오차를 수정했습니다.
- **레퍼런스 문서 경로 수정**: 영문·한글 테스트 케이스 문서의 격리 런타임 E2E 스크립트 경로 표기를 실제 위치로 동기화했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 업그레이드 후 데스크톱 호스트 앱을 1회 재시작하고 원격 웹(Remote Web) 번들을 다시 빌드하세요:

```bash
node ./bin/addon-host.js --build-remote --out-dir ./dist/remote
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.6...v3.9.7
