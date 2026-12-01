# Extenra v3.7.4 (2026-12-01)

UI stability patch release preserving Addon Manager scroll position and visual viewport alignment across trust approvals, revocations, status banner updates, and panel refreshes.

## Highlights

- **Persistent Addon Manager Scroll Preservation**: Eliminated unwanted jumps back to the top of the Desktop Addon Manager when approving or revoking plugin trust, toggling preferences, or refreshing status.
- **Banner Layout-Shift Anchor Compensation**: Automatically compensates scroll offset when temporary confirmation or error banners appear or clear above a scrolled addon list.

## Fixed

- **Desktop Addon Manager Scroll Reset on Re-Render**: Reused persistent style and scrollable panel containers across renders, preserved panel and outer scroll container positions, and added viewport anchor compensation for top banner height changes.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.7.3...v3.7.4

---

# Extenra v3.7.4 (한국어)

배포일: 2026-12-01

데스크톱 애드온 관리 화면에서 신뢰 승인·해제 및 상태 갱신 시 스크롤 위치가 맨 위로 이동하던 현상을 해결하고 뷰포트 정렬을 유지하는 UI 안정성 패치 릴리즈입니다.

## 핵심 변경사항

- **애드온 관리 화면 스크롤 위치 보존**: 플러그인 신뢰 승인·해제, 설정 전환 및 상태 새로고침 중에도 현재 보고 있던 스크롤 위치가 초기화되지 않도록 개선했습니다.
- **상단 배너 레이아웃 시프트 보정**: 스크롤이 내려간 상태에서 상단 알림·오류 배너가 표시되거나 사라질 때 화면에 보이던 카드 기준으로 스크롤 오프셋을 자동 보정합니다.

## 수정 사항

- **재렌더링 시 스크롤 초기화 수정**: 패널 스타일과 스크롤 컨테이너를 재사용하고, 패널 및 상위 스크롤 오프셋 복원과 상단 배너 높이 변화에 따른 스크롤 앵커 보정을 적용했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.7.3...v3.7.4
