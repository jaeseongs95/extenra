# Extenra v3.9.3 (2026-12-02)

Patch release isolating host conversation views from Settings sidebar discovery, section-action mutation observers, and Remote Web chrome synchronization so message loading and streaming remain interference-free.

## Highlights

- **Shared Selector & Conversation View Exclusion Guard**: Added a shared, zero-dependency ancestor-exclusion helper (`isInsideSelectorList` / `matchesDomSelector` with `[attr$="..."]` suffix support) in the renderer ignore guard so all host observers share a single linear containment check without vendor coupling.
- **Settings UI Conversation Isolation**: Wired `uiAnchors['conversation-view']` from the renderer kernel into the Desktop Settings UI controller so mutations and nodes inside conversation views never trigger synchronous anchor candidate scans or unintended DOM insertion.
- **Section Action & Remote Web Observer Filtering**: Propagated `uiAnchors['conversation-view']` as default excluded ancestors for section-action observers and filtered conversation-region mutations out of the Remote Web chrome sync observer.

## Fixed

- **Unintended Anchor Scans During Conversation History Loading**: Prevented Settings UI and Section Action `MutationObserver` callbacks from scanning message containers when older conversation turns load or stream.
- **Attribute Suffix Selector Matching (`$=`)**: Extended the fallback selector matcher for mock/minimal DOM environments to evaluate `$=` attribute suffix rules consistently with native `Element.matches()`.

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.2...v3.9.3

---

# Extenra v3.9.3 (한국어)

배포일: 2026-12-02

대화 이력 불러오기 및 응답 스트리밍 중 호스트 설정 UI·섹션 액션·원격 웹 옵저버가 대화 본문 DOM에 접근·스캔하거나 의도치 않게 개입하지 않도록 대화 뷰 격리를 강화한 패치 릴리즈입니다.

## 주요 변경 사항

- **공통 조상 선택자 제외 가드**: 렌더러 ignore-guard 계층에 `[attr$="..."]` 접미사 매칭을 포함한 공통 조상 제외 헬퍼(`isInsideSelectorList` / `matchesDomSelector`)를 추가해 벤더 중립적(SOLID #0)으로 대화 영역 제외 규칙을 일원화했습니다.
- **설정 UI 대화 영역 격리**: 렌더러 커널이 `uiAnchors['conversation-view']`를 데스크톱 설정 UI 컨트롤러로 전달해, 대화 컨테이너 내부의 DOM 변경이나 유사 키워드 목록에 대해 동기 후보 스캔 및 사이드바 오탐 삽입이 발생하지 않도록 차단했습니다.
- **섹션 액션·원격 웹 옵저버 필터링**: 섹션 액션 레지스트리에 대화 뷰 기본 제외 조상을 연결하고, 원격 웹 크롬 동기화 옵저버가 대화 본문 변경으로 반복 예약되지 않도록 필터링했습니다.

## 수정 사항

- **과거 메시지 로딩 중 불필요한 전수 스캔 제거**: 대화 턴이 대량 삽입되거나 갱신될 때 설정 UI 및 섹션 액션 `MutationObserver`가 대화 DOM을 동기 순회하던 경로를 차단했습니다.
- **속성 접미사(`$=`) 폴백 매칭 보완**: `Element.matches()`가 없는 경량 DOM 환경에서도 `[attr$="..."]` 제외 선택자가 네이티브 DOM과 동일하게 평가되도록 보완했습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.2...v3.9.3
