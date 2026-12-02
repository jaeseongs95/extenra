# Extenra v3.9.1 (2026-12-02)

Patch release resolving Remote Web userscript manager auto-update failures when fetching updated metadata or bundle scripts through the Remote Host Bridge.

## Highlights

- **Browser Extension Auto-Update CORS & Preflight Support**: Enabled `OPTIONS` preflight handling and exact `Origin` CORS reflection for browser extension schemes (`extension://`, `chrome-extension://`, `moz-extension://`, `safari-web-extension://`) and allowlisted web origins on the Remote Host Bridge bundle delivery endpoint.
- **Preserved Strict Security Boundaries**: Rejected arbitrary web origins, malformed origins, disallowed HTTP methods, and invalid bundle tokens while retaining `no-store`, `nosniff`, and Private Network Access (PNA) preflight headers.

## Security

- **Exact Origin Validation on Bundle Delivery**: Confined reflected bundle CORS headers strictly to validated browser extension origins and configured allowlisted origins rather than wildcard (`*`) responses.

## Fixed

- **Remote Web Userscript Auto-Update Checks**: Fixed `OPTIONS` preflight requests on Remote Web `.meta.js` / `.user.js` bundle URLs failing with HTTP 405 and missing `Access-Control-Allow-Origin` headers in Chromium/Edge/Firefox userscript managers (including Edge on Android `extension://` requests carrying `Accept` and `Cache-Control` headers).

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
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.9.0...v3.9.1

---

# Extenra v3.9.1 (한국어)

배포일: 2026-12-02

Remote Host Bridge를 통해 원격 웹 유저스크립트 관리자(Violentmonkey 등)가 `.meta.js`/`.user.js` 자동 업데이트를 확인할 때 실패하던 문제를 수정한 패치 릴리즈입니다.

## 핵심 변경사항

- **브라우저 확장 프로그램 자동 업데이트 CORS 및 프리플라이트 지원**: Remote Host Bridge 번들 배포 경로에서 브라우저 확장 프로그램 스킴(`extension://`, `chrome-extension://`, `moz-extension://`, `safari-web-extension://`)과 허용된 웹 출처의 `OPTIONS` 프리플라이트 및 정확한 출처 기반 CORS 응답 헤더를 지원하도록 개선했습니다.
- **기존 보안 경계 유지**: 임의의 외부 웹 출처, 비정상 출처, 비허용 메서드 및 잘못된 번들 토큰 요청을 차단하고 `no-store`, `nosniff` 및 사설 네트워크 접근(PNA) 프리플라이트 보호를 그대로 유지합니다.

## 보안 강화

- **번들 배포 경로의 엄격한 출처 검증**: 와일드카드(`*`) 대신 검증된 브라우저 확장 프로그램 출처와 허용 목록에 등록된 출처만 정확히 반영하도록 제한했습니다.

## 버그 수정

- **원격 웹 유저스크립트 업데이트 확인 실패 수정**: 모바일 Edge(Android `extension://`) 등에서 `Accept`·`Cache-Control` 헤더와 함께 전송되는 번들 URL의 `OPTIONS` 프리플라이트가 HTTP 405로 거절되고 `Access-Control-Allow-Origin` 헤더가 누락되어 업데이트 정보 조회에 실패하던 문제를 수정했습니다.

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
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.9.0...v3.9.1
