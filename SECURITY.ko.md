# 보안 정책 (Security Policy)

[English](SECURITY.md) | **한국어**

## 지원 버전

아래 표에 표시된 버전 라인에 대해서만 보안 업데이트를 제공합니다. 지원이 종료된 버전을 사용 중인 경우 최신 지원 버전으로 업그레이드하시기 바랍니다.

| 버전 | 보안 지원 여부 |
| --- | :---: |
| `3.10.x` | 지원 |
| `< 3.10.0` | 미지원 |

## 취약점 제보 방법

**보안 취약점은 절대 공개 GitHub Issue, Pull Request 또는 Discussion에 등록하지 마십시오.**

반드시 GitHub **비공개 취약점 제보(Private Vulnerability Reporting)**를 이용해 주십시오:

1. 저장소의 **Security** 탭 -> **Advisories** -> **Report a vulnerability**로 이동합니다:
   https://github.com/jaeseongs95/extenra/security/advisories/new
2. 신속한 확인과 조치를 위해 아래 정보를 함께 기재해 주세요:
   - 영향받는 Extenra 버전 및 실행 환경(운영체제, Node.js 버전, Desktop 또는 Remote Web 환경)
   - 취약점 유형 및 예상 영향 범위
   - 최소 재현 절차 및(가능한 경우) 권장 완화 방안

## 책임 있는 공개(Coordinated Disclosure) 절차

1. **접수 확인**: 비공개 제보 접수 후 영업일 기준 5일 이내 확인 회신을 목표로 합니다.
2. **비공개 검증 및 수정**: 비공개 공간에서 재현·수정·회귀 검증을 완료하고 패치 릴리즈를 준비합니다.
3. **배포 및 안내**: 패치 버전이 공개된 이후 업그레이드를 권장하는 고수준 릴리즈 노트를 발행하며, 필요한 경우 GitHub Security Advisory(GHSA)를 게시합니다(제보자가 원할 경우 크레딧 표기).

## 범위 안내

- Extenra의 신뢰 경계와 격리 모델은 [보안 모델](docs/security-model.ko.md)을 참고하세요.
- 지원 종료 버전, 사용자가 임의로 변조한 런타임 번들, 또는 본 저장소 통제 범위 밖의 서드파티 호스트 애플리케이션 자체 결함은 패치 범위 외로 분류될 수 있습니다. 다만 방어적 검증이나 문서 개선에 도움이 되는 제보는 언제든 환영합니다.
