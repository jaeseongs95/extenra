# Extenra v3.8.2 (2026-12-02)

Defense-in-depth hardening and Windows long-path reliability release across the Extenra host runtime, update manager, installer, renderer I/O layer, and `@extenra/sdk`.

## Highlights

- **Explicit Host Approval for Trusted Addon Updates**: Trusted plugin updates require explicit host approval instead of automatic background updates, paired with broadened manifest permission-change verification during updates.
- **Hardened Renderer I/O & Gesture Guardrails**: Strengthened browser file-export allowlist validation and user-gesture enforcement for isolated addon contexts.
- **Configuration File, Install Lock & SDK Improvements**: Applied stricter regular-file and bounded-size verification for bridge and trust configuration files, reinforced lock-time validation during addon installation, broadened static analysis checks in `@extenra/sdk`, and improved thin loader shim compactness on long Windows paths.

## Security & Hardening

- **Update Governance & Permission-Change Verification**: Expanded manifest diffing across runtime capabilities, bridges, and host configuration declarations, while requiring explicit host approval before applying updates to `trusted` plugins.
- **Isolated Renderer Validation**: Replaced shared runtime lookups in browser export allowlists and user-gesture verification with self-contained immutable validation helpers.
- **File Boundary & Lock Validation**: Enforced regular-file type and file-size bounds on bridge and trust configuration reads, and re-validated installation state inside the synchronization lock.
- **SDK Static Analysis**: Expanded `ag-addon check` static analysis coverage for indirect call and alias patterns.

## Fixed

- **Long-Path Thin Loader Shim Headroom**: Improved internal shim variable allocation and prefix compaction so generated entry shims remain strictly under the 4096-byte budget even on deep Windows workspace paths.

## Upgrading & Verification

- Recommended upgrade for existing desktop installations:

```bash
node ./bin/addon-host.js --upgrade
```

- Release archives include `SHA256SUMS.txt` matching every published release artifact.
- Full Changelog: https://github.com/jaeseongs95/extenra/compare/v3.8.1...v3.8.2

---

# Extenra v3.8.2 (한국어)

배포일: 2026-12-02

Extenra 호스트 런타임, 업데이트 관리자, 설치기, 렌더러 I/O 계층 및 `@extenra/sdk` 전반의 심층 방어(defense-in-depth)와 Windows 긴 경로 안정성을 강화한 릴리즈입니다.

## 핵심 변경사항

- **신뢰 애드온 업데이트의 호스트 명시 승인 의무화 및 권한 변경 검사 보강**: `trusted` 등급 애드온의 자동 자체 업데이트 대신 호스트의 명시적 승인을 요구하도록 변경하고, 애드온 업데이트 시 매니페스트 전반의 권한 확장 감지를 강화했습니다.
- **렌더러 파일 I/O 및 사용자 제스처 검증 강화**: 격리된 애드온 컨텍스트에서 동작하는 파일 내보내기 허용 목록 검사와 사용자 제스처 확인 로직의 내성을 보강했습니다.
- **구성 파일 경계·설치 잠금·SDK 정적 검사 및 로더 심 압축 개선**: 브리지 및 신뢰 정책 구성 파일 읽기에 정규 파일 형식·크기 제한 검사를 적용하고, 설치 동기화 락 내부 재검증과 SDK 정적 분석 범위, 긴 Windows 경로용 4KB 미만 로더 심 압축 여유를 개선했습니다.

## 보안 및 안정성 강화

- **업데이트 승인 및 권한 확장 감지 강화**: 애드온 업데이트 시 기능·브리지·설정 접근 범위 전반의 권한 확장 여부를 폭넓게 점검하고, `trusted` 애드온 업데이트는 호스트 승인을 거치도록 제한했습니다.
- **격리 컨텍스트 검증 견고화**: 브라우저 내보내기 파일명·MIME 허용 목록 검사 및 사용자 제스처 확인이 공유 실행 환경 상태에 영향받지 않도록 자체 불변 검증 로직으로 정비했습니다.
- **파일 형식·잠금 경계 보강**: 호스트 브리지 및 신뢰 정책 구성 파일에 정규 파일 확인과 크기 상한을 적용했으며, 애드온 설치 시 동기화 락 내부에서 설치 상태와 다운그레이드 여부를 다시 검증하도록 보강했습니다.
- **SDK 정적 검사 확장**: `ag-addon check` 정적 분석기의 간접 호출 및 별칭 패턴 탐지 범위를 넓혔습니다.

## 버그 수정

- **긴 Windows 경로에서 얇은 로더 심 4KB 예산 여유 확보**: 로더 심 내부 식별자 할당과 접두사 압축을 개선하여 깊은 Windows 작업 경로에서도 생성되는 엔트리 심이 4096바이트 미만으로 유지되도록 수정했습니다.

## 업그레이드 및 검증 정보

- 기존 데스크톱 설치 환경 업그레이드 명령:

```bash
node ./bin/addon-host.js --upgrade
```

- 모든 릴리즈 아카이브는 `SHA256SUMS.txt` 체크섬 파일과 함께 검증됩니다.
- 전체 변경 내역: https://github.com/jaeseongs95/extenra/compare/v3.8.1...v3.8.2
