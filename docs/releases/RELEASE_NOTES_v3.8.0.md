# Extenra v3.8.0 (2026-12-02)

Mobile-first Remote Web release introducing a non-overlapping draggable launcher, native Settings integration for both desktop and mobile sheets, auto-updating remote userscript distribution through the Host Bridge, and responsive Korean UX polish.

## Highlights

- **Mobile-First Remote Web Launcher & Dock**: Introduced a repositionable floating `Addons` pill that stays clear of the bottom composer bar, plus a drawer-docked status & widget tray with a pin-to-bottom toggle.
- **Native Settings Entry (Desktop & Mobile) & Iframe Delegation**: Automatically integrates `Addon Manager` into both Desktop Settings sidebars and Mobile Settings bottom sheets, hides the floating pill when native Settings is visible, and suppresses duplicate outer host shells when a delegated workspace iframe is active.
- **Auto-Updating Remote Userscript via Native Host Bridge**: Serves timestamped `.meta.js` and `.user.js` updates over a dedicated read-only bundle token, with one-click **Copy Auto-Update Install URL** in the Desktop Addon Manager.
- **Responsive Mobile Modals & Full Korean Localization**: Fits tall overlay modals cleanly within mobile `visualViewport` bounds with scrollable bodies and wrapping header titles, and localizes the entire Remote Web drawer and Host Bridge pane into Korean.

## Added

- **Auto-Updating Remote Bundle Endpoint**: Added `/bundle/<bundleToken>/...` distribution and token rotation in the Native Host Bridge so Violentmonkey/Tampermonkey can update packed remote bundles directly without re-scanning LAN QR codes.
- **Mobile Settings Bottom-Sheet Nav Injection**: Added direct sibling navigation injection after `Provide Feedback` (excluding the separate footer Account row) with native chevron styling.

## Changed

- **Remote Web Drawer & Host Bridge Localization**: Translated drawer profile headers, tab labels (`애드온`, `설정 탭`, `진단`, `호스트 브리지`), status badges, empty states, HTTPS host consent controls, and all Host Bridge connection controls for Korean locales.
- **Userscript Directive Parsing**: Replaced regular-expression directive parsing with deterministic line-by-line parsing when injecting `@updateURL` and `@downloadURL`.

## Fixed

- **Mobile Modal Clipping & Header Title Truncation**: Propagated computed max-height into Shadow DOM modal shells using CSS custom properties, clamped overlays against `visualViewport` height and safe-area insets, and allowed header metadata to wrap cleanly without truncating titles to a single character.
- **Mobile Drawer Tab Overflow & Composer Overlap**: Prevented the horizontal tab bar from collapsing when addon cards overflow and lifted floating controls above bottom composer bars on narrow viewports.
- **CJK IME Composition & Mutation Filtering**: Filtered contenteditable subtrees and deferred DOM observer callbacks safely during Korean IME composition.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- For mobile auto-updates in Violentmonkey/Tampermonkey, copy the bridge auto-update URL once from **Desktop Settings → Addon Manager → Remote Host Bridge** (**Copy Auto-Update Install URL** / **모바일 자동 업데이트 URL 복사**) and install over your existing script.
- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.7.4...v3.8.0

---

# Extenra v3.8.0 (한국어)

배포일: 2026-12-02

드래그 가능한 비겹침 플로팅 런처, 데스크톱·모바일 설정 화면 직접 진입, 네이티브 호스트 브리지를 통한 유저스크립트 자동 업데이트, 반응형 모바일 모달 및 전체 한글화를 제공하는 모바일 우선 Remote Web 기능 릴리즈입니다.

## 핵심 변경사항

- **모바일 우선 Remote Web 런처 및 위젯 트레이**: 하단 입력창과 겹치지 않도록 자동 회피하고 세로로 드래그 이동할 수 있는 `Addons` 플로팅 버튼과, 드로어 내부 기본 도킹 및 하단 고정 전환을 지원하는 상태바·위젯 트레이를 도입했습니다.
- **기본 설정 화면 직접 통합(데스크톱·모바일) 및 Iframe 위임 정리**: 데스크톱 설정 사이드바와 모바일 설정 바텀시트에 `애드온 관리` 항목을 자동으로 추가하고, 기본 설정 화면 표시 중에는 플로팅 버튼을 숨기며, 위임된 워크스페이스 iframe이 활성화되면 바깥쪽 중복 호스트 셸을 숨깁니다.
- **호스트 브리지 기반 유저스크립트 자동 업데이트**: 전용 읽기 전용 번들 토큰 경로를 통해 버전 타임스탬프가 포함된 `.meta.js`/`.user.js`를 제공하며, 데스크톱 **설정 → 애드온 관리 → 원격 호스트 브리지**에서 **모바일 자동 업데이트 URL 복사** 버튼으로 1회 설치 URL을 복사할 수 있습니다.
- **모바일 모달 뷰포트 맞춤 및 전체 한글화**: 모바일 화면에서 긴 설정 모달이 하단바에 잘리거나 제목이 `한...`으로 줄어들지 않도록 `visualViewport` 맞춤, Shadow DOM 최대 높이 전달, 스크롤 및 헤더 줄바꿈을 적용하고 드로어·호스트 브리지 탭 UI 전체를 한국어로 통일했습니다.

## 신규 기능

- **원격 유저스크립트 자동 업데이트 엔드포인트**: LAN QR 재설치 없이 Violentmonkey/Tampermonkey에서 **업데이트 확인**만으로 최신 번들을 받을 수 있도록 읽기 전용 `/bundle/<bundleToken>/...` 경로와 토큰 재발급을 추가했습니다.
- **모바일 설정 바텀시트 메뉴 통합**: 별도 하단 `계정` 영역을 제외하고 `피드백 보내기` 바로 아래에 동일한 스타일과 꺾쇠 아이콘을 갖춘 `애드온 관리` 버튼을 삽입합니다.

## 개선 및 변경

- **Remote Web 드로어 및 호스트 브리지 한글화**: 드로어 프로필 라벨, 탭(`애드온`, `설정 탭`, `진단`, `호스트 브리지`), 상태 배지, 빈 목록 안내, HTTPS 호스트 동의 UI 및 호스트 브리지 연결 카드 전체를 한국어 로케일에 맞게 번역했습니다.
- **유저스크립트 메타데이터 지시문 파싱 개선**: `@updateURL`/`@downloadURL` 주입 시 정규식 대신 줄 단위 선형 파싱을 사용하도록 개선했습니다.

## 버그 수정

- **모달 하단 잘림 및 제목 축소 수정**: CSS 사용자 정의 속성으로 계산된 최대 높이를 Shadow DOM 내부까지 전달하고 `visualViewport`·안전 영역(`safe-area-inset-bottom`) 기준 클램핑 및 헤더 메타 줄바꿈을 적용했습니다.
- **모바일 드로어 탭 바 찌그러짐 및 입력창 겹침 수정**: 애드온 목록이 길 때 탭 바가 압축되던 문제와 좁은 화면에서 플로팅 UI가 하단 입력창을 가리던 문제를 해결했습니다.
- **한글 IME 조합 중 DOM 옵저버 간섭 방지**: 편집 영역 하위 트리를 제외하고 IME 조합 중 콜백을 안전하게 지연 처리합니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모바일 자동 업데이트를 사용하려면 데스크톱 **설정 → 애드온 관리 → 원격 호스트 브리지**에서 **모바일 자동 업데이트 URL 복사** 버튼을 눌러 주소를 복사한 뒤, 모바일 브라우저 주소창에서 1회 열어 기존 스크립트 위에 설치하세요.
- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.7.4...v3.8.0
