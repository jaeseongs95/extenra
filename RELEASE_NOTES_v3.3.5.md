# Extenra v3.3.5

## English

### Bug Fixes
- **Section-Action Registry 30ms `MutationObserver` Self-Recreation Loop & Click Loss**:
  - Replaced unconditional `removeChild` + `buildButtonElement` teardown in `src/runtime/renderer/section-action-registry.js` with in-place reconciliation (`syncButtonElement`, `syncOptionalSpan`, `reconcileGroupChildren`, `isExactChildList`) so unchanged section action buttons incur **0 DOM writes** and keep their DOM node identity across unrelated page mutations, updates, and reordering.
  - Added self-mutation filtering (`isSelfOnlyMutations` / `isOwnedNode`), `observer.takeRecords()` draining in `syncDomNow()`, idempotent `ensureStyle()` CSS writes, and accurate `mounted` state reporting when wrappers detach.
  - Fixes unresponsive section action buttons (such as `antigravity-mcp-manager`'s "MCP 매니저" button) whose `<button>` element was previously detached mid-click between `mousedown` and `mouseup`.
  - Added regression test `TC-V335-SEC-07` in `test/unit/v330-ui-i18n-section-actions.test.js`.

### Quality, Testing & CI
- **90%+ Overall Code Coverage**:
  - Added 23 unit/branch/error-path tests (`test/unit/v334-coverage-90-main.test.js`, `v334-coverage-90-renderer.test.js`, `v334-coverage-90-remote-cli.test.js`) and updated `test:coverage` exclusions so Node v24 includes `@extenra/sdk/src/test-host.js`, lifting official SonarQube **Overall Code Coverage** from `83.4%` to **`90.2%`** (`Quality Gate: OK`, `0` open issues, `0` analysis warnings).
- **Git Flow & Public-Safe SonarQube CI**:
  - Adopted Git Flow (`feature/*`, `fix/*` → `develop` → `main`) and added `.github/workflows/sonarqube.yml` on `develop` using `SonarSource/sonarqube-scan-action@v8.5.1` with `sonar.verbose=false` and `sonar.log.level=INFO` (DEBUG/TRACE disabled).
- **Compatibility**:
  - Verified full compatibility with **Antigravity Desktop v2.36.0** (`--reconcile` / `--launch` / `--doctor` healthy) and 100% backward compatibility with all existing AddonManifest v1/v2/v3 plugins and profiles.

---

## 한국어

### 결함 수정
- **섹션 액션 레지스트리 30ms `MutationObserver` 자체 DOM 재생성 무한 루프 및 클릭 유실 수정**:
  - `src/runtime/renderer/section-action-registry.js`의 `syncDomNow()`가 매 호출마다 `<button>`을 전부 제거·재생성하던 로직을 제자리 갱신(`syncButtonElement`, `syncOptionalSpan`, `reconcileGroupChildren`, `isExactChildList`)으로 교체해, 변경이 없을 때 **DOM 쓰기 0회**와 버튼 DOM 노드 동일성을 보장합니다.
  - `MutationObserver` 자체 변이 필터링(`isSelfOnlyMutations`, `isOwnedNode`), `syncDomNow()` 종료 시 `observer.takeRecords()` 드레인, `ensureStyle()` 동일 CSS 재대입 방지 및 분리 시 `mounted` 상태 정확도를 보강했습니다.
  - 이로써 `antigravity-mcp-manager`의 "MCP 매니저" 등 섹션 액션 버튼이 `mousedown`~`mouseup` 사이에 detach되어 클릭이 유실되던 결함을 해소했습니다.
  - `test/unit/v330-ui-i18n-section-actions.test.js`에 회귀 시험(`TC-V335-SEC-07`)을 추가했습니다.

### 품질 · 테스트 · CI
- **전체 코드 커버리지 90%+ 달성**:
  - 메인·렌더러·원격 CLI 분기 및 실패 경로 테스트 23건(`v334-coverage-90-main/renderer/remote-cli.test.js`)을 추가하고 `test:coverage` 제외 패턴을 보정해, 기존 단언·`sonar.exclusions` 변경 없이 공식 SonarQube **전체 코드 커버리지 `90.2%`**(`Quality Gate: OK`, 미해결 이슈 `0`건, 분석 경고 `0`건)를 달성했습니다.
- **Git Flow 및 공개 저장소 안전 SonarQube CI 연동**:
  - Git Flow(`feature/*`, `fix/*` → `develop` → `main`)를 적용하고 `develop` 브랜치에 `.github/workflows/sonarqube.yml`을 추가(`sonar.verbose=false`, `sonar.log.level=INFO`로 DEBUG/TRACE 로그 비활성화)했습니다.
- **호환성**:
  - **Antigravity Desktop v2.36.0** 호환성(`--reconcile` · `--launch` · `--doctor` 정상)과 기존 AddonManifest v1/v2/v3 플러그인 및 프로필 100% 하위 호환성을 유지합니다.
