# Extenra v3.3.6

## English

### Performance Optimizations
- **Linear-Time CSS Validation & Scoping (`src/runtime/renderer/style-manager.js`)**:
  - Unified repeated per-rule `O(R × N)` top-level `;` EOF scans across `hasForbiddenOwnerSiblingSelector`, `hasForbiddenOwnerNesting`, and `scopeCssToOwner` into a single-pass `findNextTopLevelMatch` scanner.
  - Bounded hex-escape lookahead slices to 7 characters (`s.slice(i + 1, i + 8)`) in `decodeIdentEscapesForUrlCheck` and `hasDangerousUnquotedEscape`, and added fast-path short-circuits when CSS contains no comments, escapes, `url(`, or CR/FF/NUL characters — preserving 100% of security checks.
  - Measured benchmark (10 × 95KB escaped CSS): **`34,124.46 ms → 268.39 ms` (`127.1×` faster, `-99.2%`)**.
- **Zero-Scan Streaming Observers & O(1) Mounted Fast-Path (`src/runtime/renderer/section-action-registry.js`, `src/runtime/renderer/host-settings-ui.js`)**:
  - Added `isMountedGroupLive()` (`O(depth)` parent walk) in `section-action-registry.js` so already-mounted section action groups skip `resolveTargetMountPoint()` and `querySelectorAll()` completely (30 mounted `syncDomNow()` calls: **`808.01 ms → 0.24 ms`**, `querySelectorAll: 30 → 0`).
  - Precomputed `headingSet` (`Set`) and `allExcludes`, ordered O(1) heading text matching ahead of ancestor walks, and skipped `MutationObserver` scheduling for mutations inside excluded subtrees (e.g., chat streaming).
  - Pre-indexed Settings anchor labels (`anchorTextToGroup` `Map`) and added vendor-neutral incremental mutation filtering (`mutationsMayAffectSettingsMount`) in `host-settings-ui.js`, eliminating full-document `querySelectorAll` scans during AI chat streaming (`qsa: 1 → 0` per tick).
- **Static Theme CSS & Snapshot Caching (`src/runtime/renderer/theme-i18n.js`)**:
  - Precomputed static `DARK_TOKEN_CSS`/`LIGHT_TOKEN_CSS` and frozen snapshots (`DARK_SNAPSHOT`/`LIGHT_SNAPSHOT`) once at module load (10,000 calls: **`121.31 ms → 2.30 ms`**, `52.7×` faster).
- **Regression Coverage & CI Hygiene**:
  - Added `TC-V335-PERF-08` in `test/unit/v330-ui-i18n-section-actions.test.js` and upgraded `actions/checkout` & `actions/setup-node` to `@v7` (Node 24 runtime, zero Node 20 deprecation warnings).
  - Rebuilt `dist/runtime` (`buildSha8: 39147879`) with SonarQube Quality Gate `OK` (`OverallCoverage: 90.2%`, `NewCoverage: 96.4%`, `NewDuplication: 0.0%`, `0` open issues).

---

## 한국어

### 성능 최적화
- **선형 시간 CSS 검증·스코핑 (`src/runtime/renderer/style-manager.js`)**:
  - `hasForbiddenOwnerSiblingSelector`, `hasForbiddenOwnerNesting`, `scopeCssToOwner`가 규칙마다 EOF까지 `;`를 재탐색하던 `O(R × N)` 루프를 단일 패스 `findNextTopLevelMatch`로 통합했습니다.
  - `decodeIdentEscapesForUrlCheck` · `hasDangerousUnquotedEscape`의 16진수 이스케이프 슬라이스를 7자(`s.slice(i + 1, i + 8)`)로 제한하고, 주석·이스케이프·`url(`·`\r\f\0` 부재 시 불필요한 재검증을 단락하면서 보안 검증은 100% 유지했습니다.
  - 실측 벤치마크(10 × 95KB 이스케이프 CSS): **`34,124.46 ms → 268.39 ms` (`127.1×` 가속, `-99.2%`)**.
- **스트리밍 중 전체 DOM 스캔 0회 및 O(1) 마운트 재사용 (`src/runtime/renderer/section-action-registry.js`, `src/runtime/renderer/host-settings-ui.js`)**:
  - `section-action-registry.js`에 상향 `O(depth)` 라이브 그룹 확인(`isMountedGroupLive`)을 도입해 마운트된 그룹의 `syncDomNow` 30회 실행을 **`808.01 ms → 0.24 ms`**(`querySelectorAll: 30 → 0회`)로 단축하고, `Set` 텍스트 선판정 및 제외 조상 내부 변이 스케줄링 생략을 적용했습니다.
  - `host-settings-ui.js`에 설정 앵커 `Map` 사전 인덱싱과 벤더 중립 증분 변이 필터(`mutationsMayAffectSettingsMount`)를 적용해 AI 채팅 스트리밍 중 전체 DOM 스캔을 **`0회`**로 제거했습니다.
- **테마 토큰·스냅샷 사전 캐싱 (`src/runtime/renderer/theme-i18n.js`)**:
  - 정적 `DARK_TOKEN_CSS` · `LIGHT_TOKEN_CSS` 및 동결 스냅샷을 모듈 로드 시 1회 생성·재사용합니다(10,000회 호출: **`121.31 ms → 2.30 ms`**, `52.7×` 가속).
- **회귀 시험 및 CI 정비**:
  - `test/unit/v330-ui-i18n-section-actions.test.js`에 `TC-V335-PERF-08`을 추가했고, `actions/checkout` · `actions/setup-node`를 `@v7`(Node 24 런타임, Node 20 deprecated 경고 0건)으로 전환했습니다.
  - `dist/runtime`(`buildSha8: 39147879`) 재빌드 및 SonarQube Quality Gate `OK`(`OverallCoverage: 90.2%`, `NewCoverage: 96.4%`, `NewDuplication: 0.0%`, 미해결 이슈 `0`건)를 확인했습니다.
