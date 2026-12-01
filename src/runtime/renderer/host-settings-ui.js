'use strict';

/**
 * Vendor-neutral Built-in Host Settings UI (`Addon Manager` / `애드온 관리`) — v2.5.0.
 *
 * - Runs strictly inside the privileged Renderer Kernel (World 998) using the claimed
 *   HostBridgePort admin methods (`getHostAdminState`, `setRemoteAddonPreference`).
 * - NEVER exposed on consumer plugin `addonHost` handles.
 * - Zero vendor literals (SOLID #0), zero HTML sinks (`innerHTML` / `outerHTML` /
 *   `insertAdjacentHTML` = 0), zero `eval` / `new Function`, Shadow DOM isolated.
 * - Coexists cleanly with native Settings tabs and peer plugin tabs (e.g. MCP Manager).
 */

const { SCHEMA_UI_CSS, createSchemaUiController, createHeaderLocaleSwitch } = require('./ui-schema-renderer');
const { makeResolvedPromise, invokePromiseSafe } = require('./promise-safe');

// Capture DOM/Event/JS primordials at kernel bundle load time (before any addon executes in World 998)
// using pre-uncurried bound functions so mutating Function.prototype.call, Symbol.hasInstance,
// EventTarget.prototype.addEventListener, Element.prototype.attachShadow, Node.prototype.appendChild,
// Element.prototype.setAttribute, Document.prototype.createElement, or Event.prototype.isTrusted
// cannot intercept or forge Admin UI actions.
const _uncurry = Function.prototype.bind.bind(Function.prototype.call);
const _callCaptured = _uncurry(Function.prototype.call);
const _getOwnPropDesc = Object.getOwnPropertyDescriptor;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;

function uncurryMethod(proto, prop) {
  if (!proto) return null;
  const fn = proto[prop];
  return typeof fn === 'function' ? _uncurry(fn) : null;
}

function uncurryProtoGetter(proto, prop) {
  if (!proto) return null;
  const desc = _getOwnPropDesc(proto, prop);
  return desc && typeof desc.get === 'function' ? _uncurry(desc.get) : null;
}

function captureDomPrimordials(scope) {
  const g = scope && typeof scope === 'object' ? scope : null;
  const EventCtor = g && typeof g.Event === 'function' ? g.Event : null;
  const EventTargetCtor = g && typeof g.EventTarget === 'function' ? g.EventTarget : null;
  const ElementCtor = g && typeof g.Element === 'function' ? g.Element : null;
  const NodeCtor = g && typeof g.Node === 'function' ? g.Node : null;
  const DocumentCtor = g && typeof g.Document === 'function' ? g.Document : null;
  const MutationObserverCtor = g && typeof g.MutationObserver === 'function' ? g.MutationObserver : null;

  const eventProto = EventCtor ? EventCtor.prototype : null;
  const eventTargetProto = EventTargetCtor ? EventTargetCtor.prototype : null;
  const elementProto = ElementCtor ? ElementCtor.prototype : null;
  const nodeProto = NodeCtor ? NodeCtor.prototype : null;
  const documentProto = DocumentCtor ? DocumentCtor.prototype : null;

  return _ObjectFreeze({
    hasNativeDom: Boolean(ElementCtor && EventTargetCtor && EventCtor),
    MutationObserverCtor,
    addEventListener: uncurryMethod(eventTargetProto, 'addEventListener'),
    removeEventListener: uncurryMethod(eventTargetProto, 'removeEventListener'),
    attachShadow: uncurryMethod(elementProto, 'attachShadow'),
    createElement: uncurryMethod(documentProto, 'createElement'),
    createTextNode: uncurryMethod(documentProto, 'createTextNode'),
    appendChild: uncurryMethod(nodeProto, 'appendChild'),
    removeChild: uncurryMethod(nodeProto, 'removeChild'),
    insertBefore: uncurryMethod(nodeProto, 'insertBefore'),
    setAttribute: uncurryMethod(elementProto, 'setAttribute'),
    getAttribute: uncurryMethod(elementProto, 'getAttribute'),
    removeAttribute: uncurryMethod(elementProto, 'removeAttribute'),
    eventTypeGet: uncurryProtoGetter(eventProto, 'type'),
    eventIsTrustedGet: uncurryProtoGetter(eventProto, 'isTrusted'),
    eventCurrentTargetGet: uncurryProtoGetter(eventProto, 'currentTarget'),
  });
}

const MODULE_DOM_PRIMORDIALS = captureDomPrimordials(typeof globalThis !== 'undefined' ? globalThis : null);

function isNativeTrustedEvent(ev, expectedTarget, domPrims) {
  // Enforce native Event internal-slot brand check via captured getter (zero Symbol.hasInstance / instanceof).
  if (!domPrims.eventTypeGet) {
    return false;
  }
  try {
    domPrims.eventTypeGet(ev);
  } catch (_err) {
    return false;
  }
  let trusted = false;
  if (domPrims.eventIsTrustedGet) {
    try {
      trusted = domPrims.eventIsTrustedGet(ev) === true;
    } catch (_err) {
      return false;
    }
  } else {
    // Chromium defines `isTrusted` as a non-configurable own property (data or accessor) on native Event instances.
    const ownDesc = _getOwnPropDesc(ev, 'isTrusted');
    if (!ownDesc || ownDesc.configurable !== false) {
      return false;
    }
    if (typeof ownDesc.get === 'function') {
      try {
        trusted = _callCaptured(ownDesc.get, ev) === true;
      } catch (_err) {
        return false;
      }
    } else if (ownDesc.writable === false && 'value' in ownDesc) {
      trusted = ownDesc.value === true;
    } else {
      return false;
    }
  }
  if (!trusted) return false;
  if (expectedTarget && domPrims.eventCurrentTargetGet) {
    try {
      return domPrims.eventCurrentTargetGet(ev) === expectedTarget;
    } catch (_err) {
      return false;
    }
  }
  return true;
}

const NAV_ATTR = 'data-addon-host-admin-nav';
const PLUGIN_NAV_ATTR = 'data-addon-host-plugin-settings-nav';
const PANE_ATTR = 'data-addon-host-admin-pane';
const PLUGIN_PANE_ATTR = 'data-addon-host-plugin-settings-pane';
const IGNORE_ATTR = 'data-addon-host-ignore';
const NO_TRANSLATE_ATTR = 'data-addon-host-no-translate';
const LANG_STORAGE_KEY = 'addon-host:settings-ui-lang';

const DEFAULT_SETTINGS_UI_CONFIG = Object.freeze({
  navId: 'addon-manager',
  navLabel: Object.freeze({
    en: 'Addon Manager',
    ko: '애드온 관리',
  }),
  anchorGroups: Object.freeze([
    Object.freeze(['general', '일반']),
    Object.freeze(['application', '애플리케이션', '앱']),
    Object.freeze(['appearance', '모양 및 테마', '외관', '모양', '화면']),
    Object.freeze(['shortcuts', '단축키', '바로가기']),
    Object.freeze(['notifications', '알림']),
    Object.freeze(['models', '모델']),
    Object.freeze(['browser', '브라우저']),
    Object.freeze(['editor', '에디터']),
    Object.freeze(['account', '계정']),
  ]),
});

const COPY_PAIRS = Object.freeze({
  title: ['Addon Manager', '애드온 관리'],
  subtitle: [
    'Manage addons running on the native addon host and choose which ones appear on Remote Web.',
    '네이티브 애드온 호스트에서 실행 중인 플러그인 현황과 원격 웹(Remote Web) 표시 여부를 관리합니다.',
  ],
  refresh: ['Refresh', '새로고침'],
  refreshing: ['Refreshing...', '불러오는 중...'],
  hostLabel: ['Host', '호스트'],
  buildLabel: ['Build', '빌드'],
  summaryDesktop: ['Running on Desktop', '데스크톱 실행 중'],
  summaryDesktopSub: ['Registered', '전체 등록'],
  summaryRemote: ['Shown on Remote Web', '원격 웹 표시'],
  summaryRemoteSub: ['Remote-compatible', '원격 지원'],
  summaryBundle: ['Remote Web Bundle', '원격 웹 번들'],
  bundleUpToDate: ['Up to date', '최신 상태'],
  bundleNeedsRebuild: ['Rebuild needed', '재빌드 필요'],
  bundleNotBuilt: ['Not built yet', '미빌드'],
  sectionAddons: ['Installed Native Host Addons', '네이티브 호스트 애드온 목록'],
  emptyTitle: ['No addons registered yet', '등록된 애드온이 없습니다'],
  emptyBody: [
    'Register an AddonManifest.v3 / v2 plugin with the host CLI to manage it here.',
    '호스트 CLI로 AddonManifest.v3 / v2 플러그인을 등록하면 이 화면에서 관리할 수 있습니다.',
  ],
  openSettings: ['Settings', '설정'],
  sectionPluginPages: ['Plugin Settings Pages', '플러그인 설정 페이지'],
  statusActive: ['Running', '실행 중'],
  statusDisabled: ['Disabled', '비활성'],
  statusRejected: ['Blocked', '차단됨'],
  statusFailed: ['Failed', '오류'],
  statusPending: ['Pending', '대기 중'],
  trustApproved: ['Trusted', '신뢰 승인됨'],
  trustUnapproved: ['Approval required', '승인 필요'],
  trustRestricted: ['Restricted', '제한 모드'],
  capRenderer: ['Renderer', '렌더러 UI'],
  capMainHook: ['Main Hook', '메인 훅'],
  capSettings: ['Settings', '설정 브리지'],
  capConfig: ['Config', '구성 브리지'],
  remoteToggleLabel: ['Show on Remote Web', '원격 웹 표시'],
  remoteToggleOn: ['Included', '표시함'],
  remoteToggleOff: ['Hidden', '숨김'],
  remoteReasonDesktopOnly: ['Desktop only', '데스크톱 전용'],
  remoteReasonConfigBridge: ['Local config bridge only', '로컬 설정 브리지 전용'],
  remoteReasonDisabledConfig: ['Disabled in config', '앱 설정에서 꺼짐'],
  remoteReasonTrustRequired: ['Trust approval required', '신뢰 승인 필요'],
  remoteReasonUnsupported: ['Not supported on Remote Web', '원격 웹 미지원'],
  remoteReasonUnconfigured: ['Remote Web unavailable', '원격 프로필 미구성'],
  syncTitleUpToDate: ['Remote Web bundle is synchronized', '원격 웹 번들이 최신 상태입니다'],
  syncTitleNeedsRebuild: ['Remote Web bundle needs rebuild', '원격 웹 번들 재빌드가 필요합니다'],
  syncTitleNotBuilt: ['Remote Web bundle has not been built yet', '원격 웹 번들이 아직 생성되지 않았습니다'],
  syncDescUpToDate: [
    'Your Remote Web settings match the latest bundle. For zero-PC access from any network (LTE/5G/other devices), install each addon’s public HTTPS .user.js release, or copy this single .user.js file via cloud drive/messenger once.',
    '현재 선택한 원격 웹 표시 설정이 최신 번들과 일치합니다. 외부 네트워크(LTE/5G·타 기기)에서 PC 없이 쓰려면 각 애드온의 공개 HTTPS .user.js 릴리스를 1클릭 설치하거나, 빌드된 .user.js 파일 1개를 클라우드·메신저로 옮겨 한 번만 가져오세요.',
  ],
  syncDescNeedsRebuild: [
    'Visibility preferences are saved. Run the command below to rebuild the portable Remote Web Userscript, @require host library, and secondary extension.',
    '변경된 원격 웹 표시 설정은 즉시 저장되었습니다. 아래 명령으로 휴대용 Remote Web Userscript, @require 호스트 라이브러리 및 보조 확장을 재빌드하세요.',
  ],
  syncDescNotBuilt: [
    'Run the command below to generate the portable Remote Web Userscript, @require host library, and secondary browser extension.',
    '아래 명령을 실행하면 선택한 애드온이 포함된 휴대용 Remote Web Userscript, @require 호스트 라이브러리 및 보조 브라우저 확장을 생성합니다.',
  ],
  copyCommand: ['Copy command', '명령 복사'],
  rebuildNow: ['Rebuild Bundle Now', '지금 원격 번들 빌드'],
  rebuilding: ['Rebuilding...', '빌드 중...'],
  rebuildSuccess: ['Rebuilt Remote Web bundle.', '원격 웹 번들을 최신 상태로 다시 빌드했습니다.'],
  rebuildError: ['Failed to rebuild Remote Web bundle.', '원격 웹 번들 빌드에 실패했습니다.'],
  bridgeTitle: ['Remote Host Bridge', '원격 호스트 브리지 (통합 원격 연결)'],
  bridgeDesc: [
    'Enable a single authenticated bridge on this desktop host so Remote Web connects ONCE via Pairing Code and runs all plugins (settings, config, local sidecars) without per-plugin URL/token setup.',
    '네이티브 호스트에서 인증된 단일 브리지 서버를 열면, 원격 웹의 Addons → Host Bridge 탭에서 페어링 코드 한 번만 연결해 모든 플러그인(설정·구성·로컬 사이드카)을 개별 URL/토큰 입력 없이 바로 사용할 수 있습니다.',
  ],
  bridgeToggleLabel: ['Enable Bridge Server', '원격 브리지 서버 켜기'],
  bridgeStatusRunning: ['Running', '실행 중'],
  bridgeStatusStopped: ['Stopped', '중지됨'],
  bridgePortLabel: ['Port', '포트'],
  bridgeBindLabel: ['Bind Address', '바인드 주소'],
  bridgeBindLocal: ['Local PC only (127.0.0.1)', '이 PC 전용 (127.0.0.1)'],
  bridgeBindAll: ['LAN / Reverse Proxy (0.0.0.0)', 'LAN / 터널·프록시 허용 (0.0.0.0)'],
  bridgePublicUrlLabel: [
    'Public HTTPS URL (optional, for tunnel/proxy)',
    '외부 공개 HTTPS 주소 (선택 · Cloudflare Tunnel/프록시 사용 시)',
  ],
  bridgePublicUrlPlaceholder: ['https://host-bridge.example.com', 'https://host-bridge.example.com'],
  bridgeSave: ['Save Bridge Settings', '브리지 설정 저장'],
  bridgeSaving: ['Saving...', '저장 중...'],
  bridgeSaved: ['Saved Remote Host Bridge settings.', '원격 호스트 브리지 설정을 저장했습니다.'],
  bridgeSaveError: ['Failed to update Remote Host Bridge.', '원격 호스트 브리지 설정 저장에 실패했습니다.'],
  bridgePairingLabel: [
    '1-Line Pairing Code (paste in Remote Web -> Addons -> Host Bridge)',
    '페어링 코드 (원격 웹 Addons → Host Bridge 탭에 붙여넣기)',
  ],
  bridgeCopyPairing: ['Copy Pairing Code', '페어링 코드 복사'],
  bridgeRotateToken: ['Rotate Token', '토큰 재발급'],
  bridgeTokenRotated: [
    'Rotated Remote Host Bridge token. Re-pair Remote Web.',
    '원격 호스트 브리지 토큰을 재발급했습니다. 원격 웹을 다시 페어링하세요.',
  ],
  copyServeCommand: ['Copy same-Wi-Fi QR command', '같은 Wi-Fi QR 복사 명령'],
  copyExtensionPath: ['Copy extension path', '확장 경로 복사'],
  copyUserscriptPath: ['Copy userscript path', 'Userscript 경로 복사'],
  copyBookmarklet: ['Copy bookmarklet', '북마클릿 복사'],
  userscriptGuide: [
    'Universal setup (works anywhere): Install public HTTPS addon .user.js releases (auto-updating, multi-addon coexistence), OR transfer the built .user.js file once via cloud/messenger and import it in Userscripts (iOS/iPadOS Safari) or Violentmonkey/Tampermonkey (Android Firefox / Desktop). Once imported, no PC or LAN is needed. (Optional: same-Wi-Fi QR helper only works on the same local network with firewall open; desktop Chrome/Edge fallback: chrome://extensions.)',
    '범용 설치(어디서나 동작): 공개 HTTPS 애드온 .user.js(다중 애드온 자동 공존·자동 업데이트)를 설치하거나, 빌드된 .user.js 파일 1개를 클라우드/메신저로 옮겨 iOS Safari(Userscripts)·Android Firefox/데스크톱(Violentmonkey/Tampermonkey)에 한 번만 가져오세요. 설치 후에는 PC나 사설 IP가 필요 없습니다. (보조: 같은 Wi-Fi QR 명령은 동일 네트워크·방화벽 개방 시에만 동작 / 데스크톱 Chrome·Edge: chrome://extensions.)',
  ],
  extensionGuide: [
    'Browser setup: Open chrome://extensions (Edge supported) -> Enable Developer mode -> Load unpacked -> select the copied folder path. After future rebuilds, click Reload on the extension card.',
    '브라우저 적용: chrome://extensions 열기(Edge 동일) → 개발자 모드 켜기 → 압축해제된 확장 프로그램 로드 → 복사한 확장 폴더 선택. 재빌드 후에는 확장 카드의 새로고침(↻)만 누르면 됩니다.',
  ],
  copied: ['Copied', '복사됨'],
  copyFailed: ['Copy failed', '복사 실패'],
  loadError: ['Failed to load addon host status.', '애드온 호스트 상태를 불러오지 못했습니다.'],
  saveError: ['Failed to save Remote Web preference.', '원격 웹 표시 설정 저장에 실패했습니다.'],
  loading: ['Loading addon status...', '애드온 상태를 불러오는 중...'],
  remotePrefsSaved: ['Saved Remote Web preference.', '원격 웹 표시 설정을 저장했습니다.'],
  langSwitchAria: ['Addon Manager language', '애드온 관리 언어'],
  langKo: ['한국어', '한국어'],
  langEn: ['EN', 'EN'],
  approveTrust: ['Approve Trust', '신뢰 승인'],
  approvingTrust: ['Approving...', '승인 중...'],
  confirmApproveTrust: ['Confirm & Activate', '승인 확정 및 실행'],
  cancel: ['Cancel', '취소'],
  revokeTrust: ['Revoke', '승인 해제'],
  revokingTrust: ['Revoking...', '해제 중...'],
  confirmRevokeTrust: ['Confirm Revoke', '해제 확정'],
  trustConfirmTitleNew: [
    'Review SHA-256 digest and confirm approval to activate immediately:',
    '이 신뢰 애드온의 SHA-256 무결성을 확인한 뒤 승인 확정을 눌러 즉시 실행하세요:',
  ],
  trustConfirmTitleChanged: [
    'Bundle updated since last approval — review new SHA-256 to activate:',
    '이전 승인 이후 번들이 변경되었습니다 — 새 SHA-256을 확인한 뒤 재승인하세요:',
  ],
  trustConfirmShaLabel: ['Bundle SHA-256', '번들 SHA-256'],
  trustApprovedSuccess: ['Approved and activated addon.', '애드온 신뢰 승인을 완료하고 즉시 활성화했습니다.'],
  trustApproveError: ['Failed to approve addon trust.', '애드온 신뢰 승인에 실패했습니다.'],
  trustRevokedSuccess: ['Revoked addon trust approval.', '애드온 신뢰 승인을 해제했습니다.'],
  trustRevokeError: ['Failed to revoke addon trust.', '애드온 신뢰 승인 해제에 실패했습니다.'],
  githubInstallTitle: ['Install Addon from GitHub', 'GitHub 주소로 애드온 설치'],
  githubInstallDesc: [
    'Enter an Extenra-compatible GitHub repository URL to validate its manifest and install automatically.',
    'Extenra 호환 매니페스트(addon-manifest*.json)가 있는 GitHub 저장소 주소를 입력하면 자동으로 검증·설치합니다.',
  ],
  githubInstallPlaceholder: ['https://github.com/owner/repo', 'https://github.com/owner/repo'],
  githubInstallBtn: ['Install', '설치'],
  githubInstalling: ['Installing...', '설치 중...'],
  githubInstallEmpty: ['Enter a GitHub repository URL.', 'GitHub 저장소 주소를 입력하세요.'],
  githubInstallSuccessActive: ['Installed and activated addon.', 'GitHub에서 애드온을 설치하고 즉시 활성화했습니다.'],
  githubInstallSuccessNeedsTrust: [
    'Installed addon. Review SHA-256 below and click Confirm & Activate to run it.',
    'GitHub에서 애드온을 설치했습니다. 아래 SHA-256을 확인한 뒤 승인 확정을 눌러 실행하세요.',
  ],
  githubInstallError: ['Failed to install addon from GitHub.', 'GitHub에서 애드온을 설치하지 못했습니다.'],
  errInvalidGithubUrl: ['Invalid GitHub repository URL.', '올바른 GitHub 저장소 주소가 아닙니다.'],
  errNotExtenraPlugin: [
    'Repository does not contain a valid Extenra manifest.',
    '저장소에 유효한 Extenra 매니페스트(addon-manifest*.json)가 없습니다.',
  ],
  errPrebuiltMissing: [
    'Prebuilt addon bundle is missing from repository and release assets.',
    '저장소와 릴리즈 에셋에 빌드된 애드온 번들이 없습니다.',
  ],
  errGithubNotFound: ['GitHub repository or tag was not found.', 'GitHub 저장소 또는 태그를 찾을 수 없습니다.'],
  errHostVersionOld: ['Installed Extenra host version is older than required.', '현재 Extenra 호스트 버전이 요구 버전보다 낮습니다.'],
  errSlotConflict: ['Addon UI slot conflicts with an installed addon.', '설치된 다른 애드온과 UI 슬롯이 충돌합니다.'],
  errTrustShaChanged: [
    'Bundle digest changed on disk before confirmation — refreshed latest digest.',
    '승인 확인 중 디스크 번들이 변경되어 최신 해시로 다시 불러왔습니다.',
  ],
});

function buildLocaleCopy(index) {
  const out = {};
  const keys = _ObjectKeys(COPY_PAIRS);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    out[k] = COPY_PAIRS[k][index];
  }
  return _ObjectFreeze(out);
}

const COPY = _ObjectFreeze({
  en: buildLocaleCopy(0),
  ko: buildLocaleCopy(1),
});

const PANEL_CSS = `
:host {
  display: block;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif;
  color: #f1f5f9;
  --surface-bg: transparent;
  --card-bg: rgba(255, 255, 255, 0.035);
  --card-bg-hover: rgba(255, 255, 255, 0.055);
  --card-border: rgba(255, 255, 255, 0.09);
  --text-primary: #f1f5f9;
  --text-secondary: #94a3b8;
  --text-muted: #64748b;
  --accent: #38bdf8;
  --accent-strong: #0284c7;
  --ok-bg: rgba(34, 197, 94, 0.14);
  --ok-fg: #4ade80;
  --ok-border: rgba(34, 197, 94, 0.3);
  --warn-bg: rgba(245, 158, 11, 0.14);
  --warn-fg: #fbbf24;
  --warn-border: rgba(245, 158, 11, 0.32);
  --err-bg: rgba(239, 68, 68, 0.14);
  --err-fg: #f87171;
  --err-border: rgba(239, 68, 68, 0.3);
  --chip-bg: rgba(148, 163, 184, 0.12);
  --chip-fg: #cbd5e1;
  --switch-off: rgba(148, 163, 184, 0.28);
  --switch-on: #22c55e;
  --focus-ring: #38bdf8;
}

@media (prefers-color-scheme: light) {
  :host([data-theme="light"]) {
    color: #0f172a;
    --card-bg: rgba(15, 23, 42, 0.03);
    --card-bg-hover: rgba(15, 23, 42, 0.055);
    --card-border: rgba(15, 23, 42, 0.12);
    --text-primary: #0f172a;
    --text-secondary: #475569;
    --text-muted: #64748b;
    --ok-bg: rgba(22, 163, 74, 0.12);
    --ok-fg: #15803d;
    --ok-border: rgba(22, 163, 74, 0.28);
    --warn-bg: rgba(217, 119, 6, 0.12);
    --warn-fg: #b45309;
    --warn-border: rgba(217, 119, 6, 0.3);
    --err-bg: rgba(220, 38, 38, 0.12);
    --err-fg: #b91c1c;
    --err-border: rgba(220, 38, 38, 0.28);
    --chip-bg: rgba(15, 23, 42, 0.07);
    --chip-fg: #334155;
    --switch-off: rgba(100, 116, 139, 0.35);
    --switch-on: #16a34a;
  }
}

* {
  box-sizing: border-box;
}

.ah-root {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 32px 28px 28px;
  max-width: 840px;
  color: var(--text-primary);
  overflow-y: auto;
  height: 100%;
  scrollbar-width: thin;
  scrollbar-color: rgba(148, 163, 184, 0.28) transparent;
}

.ah-root::-webkit-scrollbar {
  width: 8px;
}

.ah-root::-webkit-scrollbar-track {
  background: transparent;
}

.ah-root::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.25);
  border-radius: 999px;
}

.ah-root::-webkit-scrollbar-thumb:hover {
  background: rgba(148, 163, 184, 0.4);
}

.ah-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding-right: 36px;
  flex-wrap: wrap;
}

.ah-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 320px;
}

.ah-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.ah-subtitle {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.ah-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-meta-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: var(--chip-bg);
  color: var(--chip-fg);
  border: 1px solid var(--card-border);
}

.ah-lang-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--card-border);
  background: var(--card-bg);
  gap: 2px;
}

.ah-lang-btn {
  appearance: none;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  padding: 4px 8px;
  cursor: pointer;
  line-height: 1.2;
  transition: background-color 120ms ease, color 120ms ease;
}

.ah-lang-btn:hover {
  color: var(--text-primary);
}

.ah-lang-btn[aria-pressed="true"] {
  background: var(--accent-strong);
  color: #ffffff;
  font-weight: 600;
}

.ah-lang-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.ah-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--card-border);
  background: var(--card-bg);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
}

.ah-btn:hover:not(:disabled) {
  background: var(--card-bg-hover);
  border-color: rgba(148, 163, 184, 0.32);
}

.ah-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.ah-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.ah-btn-primary {
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(56, 189, 248, 0.35);
  color: #7dd3fc;
}

.ah-btn-primary:hover:not(:disabled) {
  background: rgba(56, 189, 248, 0.24);
  border-color: rgba(56, 189, 248, 0.5);
}

.ah-btn-warn {
  background: var(--warn-bg);
  border-color: var(--warn-border);
  color: var(--warn-fg);
}

.ah-btn-warn:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.22);
}

.ah-btn-danger {
  background: var(--err-bg);
  border-color: var(--err-border);
  color: var(--err-fg);
}

.ah-btn-danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.22);
}

.ah-install-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
}

.ah-install-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-install-row .ah-input {
  flex: 1 1 260px;
  min-width: 0;
}

.ah-trust-confirm {
  flex: 1 0 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--warn-bg);
  border: 1px solid var(--warn-border);
}

.ah-trust-confirm--revoke {
  background: var(--err-bg);
  border-color: var(--err-border);
}

.ah-trust-confirm-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.ah-trust-sha {
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text-secondary);
  word-break: break-all;
  user-select: all;
}

.ah-trust-confirm-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 640px) {
  .ah-summary-grid {
    grid-template-columns: 1fr;
  }
}

.ah-stat-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
}

.ah-stat-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.ah-stat-value-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.ah-stat-value {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text-primary);
}

.ah-stat-value--ok {
  color: var(--ok-fg);
}

.ah-stat-value--warn {
  color: var(--warn-fg);
}

.ah-stat-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.ah-banner {
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.45;
  border: 1px solid var(--card-border);
}

.ah-banner--error {
  background: var(--err-bg);
  border-color: var(--err-border);
  color: var(--err-fg);
}

.ah-banner--ok {
  background: var(--ok-bg);
  border-color: var(--ok-border);
  color: var(--ok-fg);
}

.ah-section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.ah-addon-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ah-addon-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 16px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.ah-addon-card:hover {
  background: var(--card-bg-hover);
  border-color: rgba(148, 163, 184, 0.22);
}

.ah-addon-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  flex: 1 1 280px;
}

.ah-addon-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-addon-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.ah-addon-ver {
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text-secondary);
  background: var(--chip-bg);
  padding: 2px 7px;
  border-radius: 6px;
}

.ah-addon-id {
  font-size: 11.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text-muted);
}

.ah-badge-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ah-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  border: 1px solid transparent;
}

.ah-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.ah-badge--ok {
  background: var(--ok-bg);
  color: var(--ok-fg);
  border-color: var(--ok-border);
}

.ah-badge--warn {
  background: var(--warn-bg);
  color: var(--warn-fg);
  border-color: var(--warn-border);
}

.ah-badge--err {
  background: var(--err-bg);
  color: var(--err-fg);
  border-color: var(--err-border);
}

.ah-badge--neutral {
  background: var(--chip-bg);
  color: var(--chip-fg);
  border-color: var(--card-border);
}

.ah-addon-control {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  flex: 0 0 auto;
}

.ah-addon-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-wrap: wrap;
}

.ah-plugin-pages-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ah-toggle-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ah-toggle-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  white-space: nowrap;
}

.ah-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 40px;
  height: 22px;
  padding: 2px;
  border: none;
  border-radius: 999px;
  background: var(--switch-off);
  cursor: pointer;
  transition: background-color 150ms ease, opacity 150ms ease;
}

.ah-switch[aria-checked="true"] {
  background: var(--switch-on);
}

.ah-switch:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.ah-switch:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.ah-switch-thumb {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
  transform: translateX(0);
  transition: transform 150ms ease;
}

.ah-switch[aria-checked="true"] .ah-switch-thumb {
  transform: translateX(18px);
}

.ah-toggle-hint {
  font-size: 11px;
  color: var(--text-muted);
  text-align: right;
}

.ah-sync-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
}

.ah-sync-card--warn {
  background: rgba(245, 158, 11, 0.08);
  border-color: var(--warn-border);
}

.ah-sync-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.ah-sync-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.ah-sync-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.ah-cmd-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-cmd-code {
  flex: 1 1 220px;
  min-width: 0;
  overflow-x: auto;
  white-space: nowrap;
  padding: 7px 11px;
  border-radius: 8px;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: rgba(0, 0, 0, 0.28);
  border: 1px solid var(--card-border);
  color: #e2e8f0;
  user-select: all;
}

.ah-delivery-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-bridge-grid {
  display: grid;
  grid-template-columns: 110px 1fr;
  gap: 10px;
}

@media (max-width: 640px) {
  .ah-bridge-grid {
    grid-template-columns: 1fr;
  }
}

.ah-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ah-field--full {
  grid-column: 1 / -1;
}

.ah-field-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
}

.ah-input,
.ah-select {
  width: 100%;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--card-border);
  background: rgba(0, 0, 0, 0.25);
  color: var(--text-primary);
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.ah-input:focus-visible,
.ah-select:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.ah-install-guide {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-secondary);
  background: rgba(15, 23, 42, 0.42);
  border: 1px solid var(--card-border);
}

.ah-empty {
  padding: 28px 20px;
  border-radius: 12px;
  border: 1px dashed var(--card-border);
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ah-empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.ah-empty-body {
  font-size: 12.5px;
  color: var(--text-secondary);
}

@media (prefers-reduced-motion: reduce) {
  .ah-btn,
  .ah-lang-btn,
  .ah-addon-card,
  .ah-switch,
  .ah-switch-thumb {
    transition: none;
  }
}
`;

const INLINE_PLUGIN_PANE_CSS = `
:host {
  all: initial;
  display: block;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  font-family: var(--ag-font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif);
  color: var(--ag-text, #f0f6fc);
}
*, *::before, *::after {
  box-sizing: border-box;
}
.ag-inline-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px 32px 28px 28px;
  max-width: 880px;
  height: 100%;
  overflow-y: auto;
  color: var(--ag-text, #f0f6fc);
}
.ag-inline-page--canvas {
  padding: 18px 28px 28px 28px;
  max-width: 1040px;
  gap: 12px;
}
.ag-inline-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-right: 36px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--ag-border, rgba(255, 255, 255, 0.1));
}
.ag-inline-header--compact {
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: none;
}
.ag-inline-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.ag-inline-title {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--ag-text, #f0f6fc);
}
.ag-inline-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1 1 auto;
  min-height: 0;
}
`;

function normalizeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeLang(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'ko' || v.startsWith('ko-')) return 'ko';
  if (v === 'en' || v.startsWith('en-')) return 'en';
  return null;
}

function readStoredLanguage(win) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.getItem === 'function') {
      return normalizeLang(storage.getItem(LANG_STORAGE_KEY));
    }
  } catch (_err) {}
  return null;
}

function writeStoredLanguage(win, lang) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(LANG_STORAGE_KEY, lang);
      return true;
    }
  } catch (_err) {}
  return false;
}

function resolveLanguage(win, doc, overrideLang) {
  const explicit = normalizeLang(overrideLang);
  if (explicit) return explicit;
  const stored = readStoredLanguage(win);
  if (stored) return stored;
  try {
    const docLang =
      doc && doc.documentElement && doc.documentElement.lang
        ? normalizeLang(String(doc.documentElement.lang))
        : null;
    if (docLang) return docLang;
    const nav = win && win.navigator;
    const navLang = nav
      ? normalizeLang(nav.language || (Array.isArray(nav.languages) ? nav.languages[0] : ''))
      : null;
    if (navLang) return navLang;
  } catch (_err) {}
  return 'en';
}

function applyShieldAttributes(el, extraNoTranslateAttributes, setAttrFn) {
  if (!el) return;
  const setAttr = typeof setAttrFn === 'function'
    ? setAttrFn
    : (target, k, v) => {
        if (typeof target.setAttribute === 'function') target.setAttribute(k, v);
      };
  setAttr(el, IGNORE_ATTR, 'true');
  setAttr(el, NO_TRANSLATE_ATTR, 'true');
  setAttr(el, 'translate', 'no');
  if (Array.isArray(extraNoTranslateAttributes)) {
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      const attr = extraNoTranslateAttributes[i];
      if (typeof attr === 'string' && attr) {
        try {
          setAttr(el, attr, 'true');
        } catch (_e) {}
      }
    }
  }
}

function resolveActionErrorReason(reason, t) {
  switch (reason) {
    case 'ERR_INVALID_GITHUB_URL':
      return t.errInvalidGithubUrl;
    case 'ERR_GITHUB_NOT_EXTENRA_PLUGIN':
      return t.errNotExtenraPlugin;
    case 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING':
      return t.errPrebuiltMissing;
    case 'ERR_GITHUB_REPO_NOT_FOUND':
      return t.errGithubNotFound;
    case 'ERR_HOST_VERSION_TOO_OLD':
      return t.errHostVersionOld;
    case 'ERR_SLOT_CONFLICT':
      return t.errSlotConflict;
    case 'ERR_TRUST_SHA_CHANGED':
      return t.errTrustShaChanged;
    default:
      return reason || null;
  }
}

function resolveRemoteReasonLabel(reason, t) {
  switch (reason) {
    case 'ERR_UNSUPPORTED_HOST_CAPABILITY':
      return t.remoteReasonDesktopOnly;
    case 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE':
      return t.remoteReasonConfigBridge;
    case 'DISABLED_IN_CONFIG':
      return t.remoteReasonDisabledConfig;
    case 'ERR_TRUST_POLICY_NOT_APPROVED':
    case 'ERR_TRUST_HASH_MISMATCH':
    case 'ERR_TRUST_POLICY_READ_FAILED':
      return t.remoteReasonTrustRequired;
    case 'ERR_REMOTE_PROFILE_UNCONFIGURED':
      return t.remoteReasonUnconfigured;
    default:
      return t.remoteReasonUnsupported;
  }
}

function hasVisibleBackground(el, win) {
  if (!el || !win || typeof win.getComputedStyle !== 'function') return false;
  try {
    const bg = String(win.getComputedStyle(el).backgroundColor || '').trim().toLowerCase();
    if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)' || bg === 'rgba(0,0,0,0)') {
      return false;
    }
    return true;
  } catch (_err) {
    return false;
  }
}

function replaceLeafText(rootEl, nextText, doc, createElFn, appendFn) {
  if (!rootEl) return;
  const textNodes = [];
  function walk(node) {
    const list = node && node.childNodes ? node.childNodes : [];
    for (let i = 0; i < list.length; i += 1) {
      const ch = list[i];
      if (!ch) continue;
      if (ch.nodeType === 3) {
        if (String(ch.nodeValue !== undefined ? ch.nodeValue : ch.textContent || '').trim().length > 0) {
          textNodes.push(ch);
        }
      } else if (ch.nodeType === 1) {
        const tag = String(ch.tagName || '').toUpperCase();
        if (tag !== 'SVG' && tag !== 'STYLE' && tag !== 'SCRIPT') {
          walk(ch);
        }
      }
    }
  }
  walk(rootEl);
  if (textNodes.length > 0) {
    for (let i = 0; i < textNodes.length; i += 1) {
      const val = i === 0 ? nextText : '';
      if ('nodeValue' in textNodes[i]) {
        textNodes[i].nodeValue = val;
      } else {
        textNodes[i].textContent = val;
      }
    }
    return;
  }
  // If cloned item contains an SVG icon alongside empty text wrapper, preserve SVG; otherwise replace text cleanly
  const hasSvg = Boolean(rootEl.querySelector && rootEl.querySelector('svg'));
  if (hasSvg && (typeof createElFn === 'function' || (doc && typeof doc.createElement === 'function'))) {
    const span = typeof createElFn === 'function' ? createElFn('span') : doc.createElement('span');
    span.textContent = nextText;
    if (typeof appendFn === 'function') appendFn(rootEl, span);
    else rootEl.appendChild(span);
    return;
  }
  rootEl.textContent = nextText;
}

function setImportantStyle(el, prop, value) {
  if (!el || !el.style) return;
  if (typeof el.style.setProperty === 'function') {
    el.style.setProperty(prop, value, 'important');
  } else {
    const camel = prop.replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
    el.style[camel] = value;
  }
}

function removeStyleProp(el, prop, restoreValue) {
  if (!el || !el.style) return;
  if (typeof el.style.removeProperty === 'function') {
    el.style.removeProperty(prop);
  }
  const camel = prop.replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
  el.style[camel] = restoreValue || '';
}

function createHostSettingsUi(doc, win, opts = {}) {
  const domPrims = MODULE_DOM_PRIMORDIALS.hasNativeDom ? MODULE_DOM_PRIMORDIALS : captureDomPrimordials(win);
  const hostBridge = opts.hostBridge || null;
  const settingsPageCoordinator = opts.settingsPageCoordinator || null;
  const themeAndI18n = opts.themeAndI18n || null;
  const settingsUiCfg = opts.settingsUi && typeof opts.settingsUi === 'object' ? opts.settingsUi : DEFAULT_SETTINGS_UI_CONFIG;
  const extraNoTranslateAttributes = Array.isArray(opts.extraNoTranslateAttributes) ? opts.extraNoTranslateAttributes : [];
  const anchorGroups =
    Array.isArray(settingsUiCfg.anchorGroups) && settingsUiCfg.anchorGroups.length > 0
      ? settingsUiCfg.anchorGroups
      : DEFAULT_SETTINGS_UI_CONFIG.anchorGroups;

  let disposed = false;
  let started = false;
  let observer = null;
  let domReadyHandler = null;
  let mountTimer = null;

  let mountedListParent = null;
  let mountedOuterSidebar = null;
  let mountedContentPane = null;
  let mountedReferenceItem = null;
  let mountedLang = null;
  let userLangOverride = readStoredLanguage(win);
  let navElement = null;
  let navInactiveColor = '';
  let pluginNavElements = [];
  let unsubSettingsPages = null;
  let unsubInlineHost = null;
  let unsubLocale = null;
  let paneHostElement = null;
  let shadowRoot = null;
  let pluginPaneHostElement = null;
  let pluginShadowRoot = null;
  let activePluginPageKey = null;
  let activePluginCloseFn = null;
  let lastActiveTheme = null;
  let isOpen = false;
  let isLoading = false;
  let lastState = null;
  let lastError = null;
  let flashMessage = null;
  let flashTimer = null;
  let pendingToggleIds = new Set();
  let pendingTrustIds = new Set();
  let confirmTrustPluginId = null;
  let confirmRevokePluginId = null;
  let githubRepoInput = '';
  let githubInstallBusy = false;
  let bridgeBusy = false;
  let rebuildBusy = false;
  let bridgeDraft = null;
  const savedChildDisplay = new WeakMap();
  const suppressedSiblingStyles = new Map(); // el -> { bg, color }
  let clickHostElement = null;
  let listClickHandler = null;

  function getNavLabel(lang) {
    const labels = settingsUiCfg.navLabel;
    if (labels && typeof labels === 'object') {
      if (lang === 'ko' && typeof labels.ko === 'string' && labels.ko.trim()) return labels.ko.trim();
      if (typeof labels.en === 'string' && labels.en.trim()) return labels.en.trim();
    }
    return lang === 'ko' ? DEFAULT_SETTINGS_UI_CONFIG.navLabel.ko : DEFAULT_SETTINGS_UI_CONFIG.navLabel.en;
  }

  function getLanguage() {
    if (themeAndI18n && typeof themeAndI18n.getLocale === 'function') {
      const fromHost = normalizeLang(themeAndI18n.getLocale());
      if (fromHost) return fromHost;
    }
    return resolveLanguage(win, doc, userLangOverride);
  }

  function setLanguage(nextLang) {
    const norm = normalizeLang(nextLang);
    if (!norm) return getLanguage();
    userLangOverride = norm;
    if (themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
      themeAndI18n.setLocale(norm, { persist: true });
    } else {
      writeStoredLanguage(win, norm);
    }
    mountedLang = norm;
    if (navElement && navElement.isConnected) {
      replaceLeafText(navElement, getNavLabel(norm), doc, safeCreateElement, safeAppendChild);
    }
    if (!disposed && isOpen) {
      renderPanel();
    }
    return norm;
  }

  const NAV_CANDIDATE_SEL = 'button, a, [role="tab"], [role="menuitem"], [role="button"], li, div';
  const anchorTextToGroup = new Map();
  for (let g = 0; g < anchorGroups.length; g += 1) {
    const group = anchorGroups[g];
    if (!Array.isArray(group)) continue;
    for (let i = 0; i < group.length; i += 1) {
      const candidate = normalizeText(group[i]);
      if (candidate && !anchorTextToGroup.has(candidate)) {
        anchorTextToGroup.set(candidate, g);
      }
    }
  }

  function matchAnchorGroupIndex(text) {
    const norm = normalizeText(text);
    if (!norm || norm.length > 48) return -1;
    const hit = anchorTextToGroup.get(norm);
    return hit === undefined ? -1 : hit;
  }

  function unwrapNavItem(el, groupIdx, stopContainer) {
    let cur = el;
    while (
      cur &&
      cur.parentElement &&
      cur.parentElement !== stopContainer &&
      cur.parentElement !== doc.body &&
      cur.parentElement !== doc.documentElement
    ) {
      const parent = cur.parentElement;
      const isSingleChild = parent.children && parent.children.length === 1;
      const isSameAnchorItem =
        parent.children &&
        parent.children.length <= 3 &&
        matchAnchorGroupIndex(parent.textContent) === groupIdx;
      if (isSingleChild || isSameAnchorItem) {
        cur = parent;
      } else {
        break;
      }
    }
    return cur;
  }

  function findSettingsSidebarAndContent() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const candidates = doc.querySelectorAll(NAV_CANDIDATE_SEL);
    const matchedLeaves = [];

    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!el || !el.parentElement) continue;
      if (el.children && el.children.length > 2) continue;
      if (!el.firstChild && !el.textContent) continue;
      const groupIdx = matchAnchorGroupIndex(el.textContent);
      if (groupIdx === -1) continue;
      if (el.getAttribute && safeGetAttribute(el, NAV_ATTR) === 'true') continue;
      if (el.closest && el.closest(`[${PANE_ATTR}="true"]`)) continue;
      // Keep only the innermost matching node so outer wrappers don't shadow actual clickable items
      let hasMatchingChild = false;
      if (el.children && el.children.length > 0 && typeof el.querySelectorAll === 'function') {
        const desc = el.querySelectorAll(NAV_CANDIDATE_SEL);
        for (let j = 0; j < desc.length; j += 1) {
          if (desc[j] !== el && matchAnchorGroupIndex(desc[j].textContent) !== -1) {
            hasMatchingChild = true;
            break;
          }
        }
      }
      if (hasMatchingChild) continue;
      matchedLeaves.push({ el, groupIdx });
    }

    if (matchedLeaves.length < 2) return null;

    // Group matched leaves by ancestor containers up to depth 4 (handles both direct siblings and wrapped items)
    const byContainer = new Map();
    for (let i = 0; i < matchedLeaves.length; i += 1) {
      const { el, groupIdx } = matchedLeaves[i];
      let container = el.parentElement;
      for (let depth = 0; depth < 4 && container && container !== doc.body && container !== doc.documentElement; depth += 1) {
        let rec = byContainer.get(container);
        if (!rec) {
          rec = { container, depthSum: 0, maxDepth: depth, groups: new Set(), items: [] };
          byContainer.set(container, rec);
        }
        if (!rec.groups.has(groupIdx)) {
          rec.groups.add(groupIdx);
          rec.depthSum += depth;
          if (depth > rec.maxDepth) rec.maxDepth = depth;
          rec.items.push({ el, groupIdx });
        }
        container = container.parentElement;
      }
    }

    let best = null;
    for (const rec of byContainer.values()) {
      if (rec.groups.size < 2) continue;
      if (
        !best ||
        rec.groups.size > best.groups.size ||
        (rec.groups.size === best.groups.size && rec.maxDepth < best.maxDepth) ||
        (rec.groups.size === best.groups.size && rec.maxDepth === best.maxDepth && rec.depthSum < best.depthSum)
      ) {
        best = rec;
      }
    }
    if (!best) return null;

    // Resolve unwrapped sibling items & true listParent inside the matched sidebar container
    const unwrappedItems = best.items.map((entry) => unwrapNavItem(entry.el, entry.groupIdx, best.container));
    const listParentCounts = new Map();
    for (let i = 0; i < unwrappedItems.length; i += 1) {
      const p = unwrappedItems[i].parentElement || best.container;
      listParentCounts.set(p, (listParentCounts.get(p) || 0) + 1);
    }
    let listParent = best.container;
    let bestParentCount = 0;
    for (const [p, count] of listParentCounts.entries()) {
      if (count > bestParentCount) {
        bestParentCount = count;
        listParent = p;
      }
    }
    const directMatchedItems = unwrappedItems.filter((item) => item.parentElement === listParent);
    const matchedList = directMatchedItems.length > 0 ? directMatchedItems : unwrappedItems;

    // Walk up up to 10 levels to locate the 2-pane split container (outerSidebar + largest right-hand contentPane)
    const sidebarRect =
      typeof best.container.getBoundingClientRect === 'function' ? best.container.getBoundingClientRect() : null;
    let cur = listParent;
    let outerSidebar = best.container;
    let contentPane = null;
    for (let depth = 0; depth < 10 && cur && cur.parentElement && cur.parentElement !== doc.documentElement; depth += 1) {
      const container = cur.parentElement;
      const curRect = typeof cur.getBoundingClientRect === 'function' ? cur.getBoundingClientRect() : null;
      const hasLayout = Boolean(curRect && curRect.width > 0 && curRect.height > 0);
      const rightBoundary = hasLayout
        ? Math.max(curRect.right, sidebarRect && sidebarRect.width > 0 ? sidebarRect.right : 0)
        : 0;
      const siblings = Array.from(container.children || []).filter((child) => child !== cur);
      const viableList = siblings.filter((sib) => {
        if (!sib || sib.nodeType !== 1) return false;
        const tag = String(sib.tagName || '').toUpperCase();
        if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'BUTTON' || tag === 'HEADER' || /^H[1-6]$/.test(tag)) {
          return false;
        }
        if (hasLayout && typeof sib.getBoundingClientRect === 'function') {
          const sibRect = sib.getBoundingClientRect();
          if (sibRect.width < 260 || sibRect.height < 200) return false;
          // Require side-by-side placement to the right (or non-overlapping horizontally)
          const horizontalOverlap = Math.min(curRect.right, sibRect.right) - Math.max(curRect.left, sibRect.left);
          if (sibRect.left < rightBoundary - 24 && horizontalOverlap > Math.min(curRect.width, sibRect.width) * 0.5) {
            return false;
          }
          return true;
        }
        // Fallback for non-layout mock DOMs: skip tiny text-only sidebar titles with no element children
        const childCount = sib.children ? sib.children.length : 0;
        const textLen = String(sib.textContent || '').trim().length;
        if (childCount === 0 && textLen < 40 && tag !== 'MAIN') return false;
        return true;
      });
      if (viableList.length > 0) {
        let chosen = viableList[0];
        if (hasLayout) {
          let bestArea = 0;
          for (let i = 0; i < viableList.length; i += 1) {
            const r = viableList[i].getBoundingClientRect();
            const area = r.width * r.height;
            if (area > bestArea) {
              bestArea = area;
              chosen = viableList[i];
            }
          }
        }
        outerSidebar = cur;
        contentPane = chosen;
        break;
      }
      cur = container;
    }

    if (!contentPane) return null;

    // Pick an INACTIVE sibling as clone template so native classes/spacing match with 0px shift
    const inactiveItem =
      matchedList.find((item) => !hasVisibleBackground(item, win) && matchAnchorGroupIndex(item.textContent) !== 0) ||
      matchedList.find((item) => !hasVisibleBackground(item, win)) ||
      matchedList[matchedList.length - 1] ||
      matchedList[0];

    return {
      listParent,
      outerSidebar,
      contentPane,
      referenceItem: inactiveItem,
      lastMatchedItem: matchedList[matchedList.length - 1] || inactiveItem,
    };
  }

  function isCloseButtonElement(el, contentPaneRect) {
    if (!el || el.nodeType !== 1) return false;
    const checkBtn = (btn) => {
      const aria = normalizeText(btn.getAttribute ? safeGetAttribute(btn, 'aria-label') : '');
      const title = normalizeText(btn.getAttribute ? safeGetAttribute(btn, 'title') : '');
      const text = normalizeText(btn.textContent);
      if (
        aria.includes('close') ||
        aria.includes('닫기') ||
        title.includes('close') ||
        title.includes('닫기') ||
        text === '×' ||
        text === '✕' ||
        text === 'x'
      ) {
        return true;
      }
      if (contentPaneRect && typeof btn.getBoundingClientRect === 'function') {
        const r = btn.getBoundingClientRect();
        if (r && r.width > 0 && r.width <= 52 && r.height > 0 && r.height <= 52) {
          if (r.right >= contentPaneRect.right - 72 && r.top <= contentPaneRect.top + 72) {
            return true;
          }
        }
      }
      return false;
    };
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'BUTTON' && checkBtn(el)) return true;
    if (contentPaneRect && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (
        r &&
        r.width > 0 &&
        r.width <= 64 &&
        r.height > 0 &&
        r.height <= 64 &&
        r.right >= contentPaneRect.right - 72 &&
        r.top <= contentPaneRect.top + 72
      ) {
        const innerBtn = el.querySelector ? el.querySelector('button') : null;
        if (innerBtn && checkBtn(innerBtn)) return true;
      }
    }
    return false;
  }

  function suppressNativeActiveSiblings() {
    let activeBg = 'rgba(255, 255, 255, 0.08)';
    let activeColor = '#f8fafc';
    if (!mountedListParent) return { activeBg, activeColor };

    const dim = (node) => {
      if (!node || !node.style || suppressedSiblingStyles.has(node)) return;
      suppressedSiblingStyles.set(node, {
        bg: node.style.backgroundColor || '',
        color: node.style.color || '',
      });
      setImportantStyle(node, 'background-color', 'transparent');
      if (navInactiveColor) {
        setImportantStyle(node, 'color', navInactiveColor);
      }
    };

    const children = Array.from(mountedListParent.children || []);
    for (let i = 0; i < children.length; i += 1) {
      const sib = children[i];
      if (!sib || sib.nodeType !== 1 || sib === navElement) continue;
      if (sib.getAttribute && (safeGetAttribute(sib, NAV_ATTR) === 'true' || safeGetAttribute(sib, PLUGIN_NAV_ATTR))) continue;
      if (hasVisibleBackground(sib, win)) {
        try {
          const cs = win.getComputedStyle(sib);
          if (cs.backgroundColor) activeBg = cs.backgroundColor;
          if (cs.color) activeColor = cs.color;
        } catch (_e) {}
      }
      dim(sib);
      if (typeof sib.querySelectorAll === 'function') {
        const inners = sib.querySelectorAll('button, span, div, a');
        for (let j = 0; j < inners.length; j += 1) {
          const inner = inners[j];
          if (hasVisibleBackground(inner, win)) {
            try {
              const ics = win.getComputedStyle(inner);
              if (ics.backgroundColor) activeBg = ics.backgroundColor;
              if (ics.color) activeColor = ics.color;
            } catch (_e2) {}
          }
          dim(inner);
        }
      }
    }
    return { activeBg, activeColor };
  }

  function restoreNativeActiveSiblings() {
    for (const [node, saved] of suppressedSiblingStyles.entries()) {
      removeStyleProp(node, 'background-color', saved.bg);
      removeStyleProp(node, 'color', saved.color);
    }
    suppressedSiblingStyles.clear();
  }

  function updateNavVisualState(active, activeTheme) {
    if (!navElement) return;
    safeSetAttribute(navElement, 'aria-selected', active ? 'true' : 'false');
    safeSetAttribute(navElement, 'data-active', active ? 'true' : 'false');
    if (active) {
      const bg = (activeTheme && activeTheme.activeBg) || 'rgba(56, 189, 248, 0.14)';
      const fg = (activeTheme && activeTheme.activeColor) || '#f8fafc';
      setImportantStyle(navElement, 'background-color', bg);
      setImportantStyle(navElement, 'color', fg);
    } else {
      removeStyleProp(navElement, 'background-color', '');
      removeStyleProp(navElement, 'color', '');
    }
  }

  function ensureNativeSuppressed() {
    if (suppressedSiblingStyles.size === 0 || !lastActiveTheme) {
      lastActiveTheme = suppressNativeActiveSiblings();
    }
    return lastActiveTheme;
  }

  function updatePluginNavVisualState(selectedKey, activeTheme) {
    for (let i = 0; i < pluginNavElements.length; i += 1) {
      const el = pluginNavElements[i];
      if (!el) continue;
      const key = el.getAttribute ? safeGetAttribute(el, PLUGIN_NAV_ATTR) : null;
      const active = Boolean(selectedKey && key === selectedKey);
      safeSetAttribute(el, 'aria-selected', active ? 'true' : 'false');
      safeSetAttribute(el, 'data-active', active ? 'true' : 'false');
      if (active) {
        const bg = (activeTheme && activeTheme.activeBg) || 'rgba(56, 189, 248, 0.14)';
        const fg = (activeTheme && activeTheme.activeColor) || '#f8fafc';
        setImportantStyle(el, 'background-color', bg);
        setImportantStyle(el, 'color', fg);
      } else {
        removeStyleProp(el, 'background-color', '');
        removeStyleProp(el, 'color', '');
      }
    }
  }

  function restoreNativeContentChildren() {
    if (!mountedContentPane) return;
    const children = Array.from(mountedContentPane.children || []);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child === paneHostElement || child === pluginPaneHostElement) continue;
      if (savedChildDisplay.has(child)) {
        child.style.display = savedChildDisplay.get(child);
        savedChildDisplay.delete(child);
      }
    }
  }

  function hideOtherContentChildren() {
    if (!mountedContentPane) return;
    const paneRect =
      typeof mountedContentPane.getBoundingClientRect === 'function'
        ? mountedContentPane.getBoundingClientRect()
        : null;
    const children = Array.from(mountedContentPane.children || []);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child === paneHostElement || child === pluginPaneHostElement) continue;
      if (isCloseButtonElement(child, paneRect)) {
        if (child.style) child.style.zIndex = '20';
        continue;
      }
      if (!savedChildDisplay.has(child)) {
        savedChildDisplay.set(child, child.style ? child.style.display || '' : '');
      }
      if (child.style) {
        child.style.display = 'none';
      }
    }
  }

  function clearFlashLater() {
    if (flashTimer) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    flashTimer = setTimeout(() => {
      flashTimer = null;
      flashMessage = null;
      if (isOpen) renderPanel();
    }, 2600);
  }

  function safeCreateElement(tag) {
    if (domPrims.hasNativeDom) {
      if (!domPrims.createElement) {
        throw new Error('ERR_UNTRUSTED_DOCUMENT');
      }
      return domPrims.createElement(doc, tag);
    }
    return doc.createElement(tag);
  }

  function safeCreateTextNode(text) {
    if (domPrims.hasNativeDom) {
      if (!domPrims.createTextNode) {
        throw new Error('ERR_UNTRUSTED_DOCUMENT');
      }
      return domPrims.createTextNode(doc, text);
    }
    return doc.createTextNode(text);
  }

  function safeAppendChild(parent, child) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.appendChild) {
        throw new Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.appendChild(parent, child);
    }
    return parent.appendChild(child);
  }

  function safeRemoveChild(parent, child) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.removeChild) {
        throw new Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.removeChild(parent, child);
    }
    return parent.removeChild(child);
  }

  function safeInsertBefore(parent, child, ref) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.insertBefore) {
        throw new Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.insertBefore(parent, child, ref);
    }
    return parent.insertBefore(child, ref);
  }

  function safeSetAttribute(el, name, value) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.setAttribute) {
        throw new Error('ERR_UNTRUSTED_DOM_ELEMENT');
      }
      domPrims.setAttribute(el, name, value);
      return;
    }
    if (typeof el.setAttribute === 'function') {
      el.setAttribute(name, value);
    }
  }

  function safeGetAttribute(el, name) {
    if (!el) return null;
    if (domPrims.hasNativeDom) {
      if (!domPrims.getAttribute) return null;
      try {
        return domPrims.getAttribute(el, name);
      } catch (_err) {
        return null;
      }
    }
    return typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
  }

  function safeRemoveAttribute(el, name) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.removeAttribute) return;
      domPrims.removeAttribute(el, name);
      return;
    }
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute(name);
    }
  }

  function safeAttachShadow(el, mode) {
    if (domPrims.hasNativeDom) {
      if (!domPrims.attachShadow) {
        throw new Error('ERR_UNTRUSTED_SHADOW_HOST');
      }
      return domPrims.attachShadow(el, { mode });
    }
    return el.attachShadow({ mode });
  }

  function safeAddEventListener(el, eventName, listener, options) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.addEventListener) return;
      try {
        domPrims.addEventListener(el, eventName, listener, options);
      } catch (_err) {
        // Non-native EventTarget fails closed
      }
      return;
    }
    if (typeof el.addEventListener === 'function') {
      el.addEventListener(eventName, listener, options);
    }
  }

  function safeRemoveEventListener(el, eventName, listener, options) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.removeEventListener) return;
      try {
        domPrims.removeEventListener(el, eventName, listener, options);
      } catch (_err) {
        // Non-native EventTarget fails closed
      }
      return;
    }
    if (typeof el.removeEventListener === 'function') {
      el.removeEventListener(eventName, listener, options);
    }
  }

  function isTrustedEvent(ev, expectedTarget) {
    if (!ev || typeof ev !== 'object') return false;
    if (domPrims.hasNativeDom) {
      return isNativeTrustedEvent(ev, expectedTarget, domPrims);
    }
    return ev.isTrusted === true;
  }

  function onTrusted(el, eventName, handler) {
    if (!el) return;
    safeAddEventListener(el, eventName, (ev) => {
      if (!isTrustedEvent(ev, el)) return;
      handler(ev);
    });
  }

  function flashCopyButton(triggerBtn, ok, t) {
    if (!triggerBtn) return;
    const prev = triggerBtn.textContent;
    triggerBtn.textContent = ok ? t.copied : t.copyFailed;
    setTimeout(() => {
      if (triggerBtn && triggerBtn.isConnected) {
        triggerBtn.textContent = prev;
      }
    }, 1500);
  }

  async function copyText(text, triggerBtn, t) {
    let ok = false;
    try {
      if (win && win.navigator && win.navigator.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
        await win.navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (_err) {
      ok = false;
    }
    if (!ok && doc && typeof doc.createElement === 'function' && typeof doc.execCommand === 'function') {
      try {
        const ta = safeCreateElement('textarea');
        ta.value = text;
        safeSetAttribute(ta, 'readonly', 'true');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        safeAppendChild(doc.body, ta);
        ta.select();
        ok = Boolean(doc.execCommand('copy'));
        ta.remove();
      } catch (_err2) {
        ok = false;
      }
    }
    flashCopyButton(triggerBtn, ok, t);
    return ok;
  }

  function handleCopyPairingCode(triggerBtn, t) {
    if (!hostBridge || typeof hostBridge.copyRemotePairingCode !== 'function') {
      flashCopyButton(triggerBtn, false, t);
      return makeResolvedPromise(false);
    }
    return invokePromiseSafe(
      () => hostBridge.copyRemotePairingCode(),
      (res) => {
        const ok = Boolean(res && res.ok === true);
        flashCopyButton(triggerBtn, ok, t);
        return ok;
      },
      () => {
        flashCopyButton(triggerBtn, false, t);
        return false;
      }
    );
  }

  function formatErrDetail(prefix, detail) {
    return detail ? `${prefix} (${detail})` : prefix;
  }

  function runBridgeConfigMutation(invokeFn, successMsg, t) {
    if (bridgeBusy) {
      return makeResolvedPromise(undefined);
    }
    bridgeBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      bridgeBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      invokeFn,
      (res) => {
        if (res?.state) {
          lastState = res.state;
          bridgeDraft = null;
        }
        if (res?.ok === true) {
          flashMessage = successMsg;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.bridgeSaveError, res?.reason);
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.bridgeSaveError, err?.message);
        finish();
      }
    );
  }

  function handleConfigureBridge(patch, t) {
    if (!hostBridge || typeof hostBridge.configureRemoteBridge !== 'function') {
      return makeResolvedPromise(undefined);
    }
    return runBridgeConfigMutation(() => hostBridge.configureRemoteBridge(patch), t.bridgeSaved, t);
  }

  function handleRotateBridgeToken(t) {
    if (!hostBridge || typeof hostBridge.rotateRemoteBridgeToken !== 'function') {
      return makeResolvedPromise(undefined);
    }
    return runBridgeConfigMutation(() => hostBridge.rotateRemoteBridgeToken(), t.bridgeTokenRotated, t);
  }

  function handleRebuildBundle(t) {
    if (typeof hostBridge?.rebuildRemoteBundle !== 'function' || rebuildBusy) {
      return makeResolvedPromise(undefined);
    }
    rebuildBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      rebuildBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.rebuildRemoteBundle(),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          flashMessage = formatErrDetail(t.rebuildSuccess, res.buildSha8);
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.rebuildError, res?.reason);
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.rebuildError, err?.message);
        finish();
      }
    );
  }

  function handleToggleRemote(addon, nextEnabled, t) {
    if (typeof hostBridge?.setRemoteAddonPreference !== 'function' || pendingToggleIds.has(addon.pluginId)) {
      return makeResolvedPromise(undefined);
    }
    pendingToggleIds.add(addon.pluginId);
    lastError = null;
    renderPanel();
    const finish = () => {
      pendingToggleIds.delete(addon.pluginId);
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.setRemoteAddonPreference(addon.pluginId, nextEnabled),
      (res) => {
        if (res?.ok === true && res.state) {
          lastState = res.state;
          flashMessage = t.remotePrefsSaved;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.saveError, res?.reason);
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.saveError, err?.message);
        finish();
      }
    );
  }

  function handleApproveAddon(addon, t) {
    if (typeof hostBridge?.approveAddonTrust !== 'function' || pendingTrustIds.has(addon.pluginId)) {
      return makeResolvedPromise(undefined);
    }
    pendingTrustIds.add(addon.pluginId);
    lastError = null;
    renderPanel();
    const finish = () => {
      pendingTrustIds.delete(addon.pluginId);
      if (!disposed && isOpen) renderPanel();
    };
    const opts = addon.liveRendererSha256 ? { expectedRendererSha256: addon.liveRendererSha256 } : undefined;
    return invokePromiseSafe(
      () => hostBridge.approveAddonTrust(addon.pluginId, opts),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          confirmTrustPluginId = null;
          confirmRevokePluginId = null;
          flashMessage = t.trustApprovedSuccess;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.trustApproveError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.trustApproveError, err?.message);
        finish();
      }
    );
  }

  function handleRevokeAddon(addon, t) {
    if (typeof hostBridge?.revokeAddonTrust !== 'function' || pendingTrustIds.has(addon.pluginId)) {
      return makeResolvedPromise(undefined);
    }
    pendingTrustIds.add(addon.pluginId);
    lastError = null;
    renderPanel();
    const finish = () => {
      pendingTrustIds.delete(addon.pluginId);
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.revokeAddonTrust(addon.pluginId),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          confirmRevokePluginId = null;
          confirmTrustPluginId = null;
          flashMessage = t.trustRevokedSuccess;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.trustRevokeError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.trustRevokeError, err?.message);
        finish();
      }
    );
  }

  function handleInstallFromGitHub(t) {
    if (typeof hostBridge?.installAddonFromGitHub !== 'function' || githubInstallBusy) {
      return makeResolvedPromise(undefined);
    }
    const cleanUrl = String(githubRepoInput || '').trim();
    if (!cleanUrl) {
      lastError = t.githubInstallEmpty;
      renderPanel();
      return makeResolvedPromise(undefined);
    }
    githubInstallBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      githubInstallBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.installAddonFromGitHub(cleanUrl),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          githubRepoInput = '';
          if (res.requiresTrustApproval && res.pluginId) {
            confirmTrustPluginId = res.pluginId;
            confirmRevokePluginId = null;
            flashMessage = t.githubInstallSuccessNeedsTrust;
          } else {
            flashMessage = t.githubInstallSuccessActive;
          }
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.githubInstallError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.githubInstallError, err?.message);
        finish();
      }
    );
  }

  function createEl(tag, className, text) {
    const el = safeCreateElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function appendGitHubInstallCard(root, t) {
    if (typeof hostBridge?.installAddonFromGitHub !== 'function') return;
    const card = createEl('div', 'ah-install-card');
    safeSetAttribute(card, 'data-ah-section', 'github-install');
    safeAppendChild(card, createEl('h3', 'ah-sync-title', t.githubInstallTitle));
    safeAppendChild(card, createEl('p', 'ah-sync-desc', t.githubInstallDesc));
    const row = createEl('div', 'ah-install-row');
    const urlInput = safeCreateElement('input');
    urlInput.className = 'ah-input';
    urlInput.type = 'url';
    urlInput.value = githubRepoInput;
    urlInput.disabled = githubInstallBusy;
    safeSetAttribute(urlInput, 'placeholder', t.githubInstallPlaceholder);
    safeSetAttribute(urlInput, 'aria-label', t.githubInstallTitle);
    safeSetAttribute(urlInput, 'data-ah-github-url', '1');
    onTrusted(urlInput, 'input', () => {
      githubRepoInput = urlInput.value;
    });
    onTrusted(urlInput, 'keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        githubRepoInput = urlInput.value;
        void handleInstallFromGitHub(t);
      }
    });
    safeAppendChild(row, urlInput);
    const installBtn = createEl(
      'button',
      'ah-btn ah-btn-primary',
      githubInstallBusy ? t.githubInstalling : t.githubInstallBtn
    );
    safeSetAttribute(installBtn, 'type', 'button');
    safeSetAttribute(installBtn, 'data-ah-github-install-btn', '1');
    if (githubInstallBusy) safeSetAttribute(installBtn, 'aria-busy', 'true');
    installBtn.disabled = githubInstallBusy;
    onTrusted(installBtn, 'click', () => {
      githubRepoInput = urlInput.value;
      void handleInstallFromGitHub(t);
    });
    safeAppendChild(row, installBtn);
    safeAppendChild(card, row);
    safeAppendChild(root, card);
  }

  function buildTrustReviewStrip(addon, t) {
    const isTrustPending = pendingTrustIds.has(addon.pluginId);
    const box = createEl('div', 'ah-trust-confirm');
    safeSetAttribute(box, 'data-ah-trust-confirm', addon.pluginId);
    const titleText = addon.approvedRendererSha256 ? t.trustConfirmTitleChanged : t.trustConfirmTitleNew;
    safeAppendChild(box, createEl('div', 'ah-trust-confirm-title', titleText));
    if (addon.liveRendererSha256) {
      safeAppendChild(box, createEl('div', 'ah-trust-sha', `${t.trustConfirmShaLabel}: ${addon.liveRendererSha256}`));
    }
    const actionsRow = createEl('div', 'ah-trust-confirm-actions');
    const confirmBtn = createEl(
      'button',
      'ah-btn ah-btn-warn',
      isTrustPending ? t.approvingTrust : t.confirmApproveTrust
    );
    safeSetAttribute(confirmBtn, 'type', 'button');
    safeSetAttribute(confirmBtn, 'data-ah-approve-confirm', addon.pluginId);
    confirmBtn.disabled = isTrustPending;
    onTrusted(confirmBtn, 'click', () => {
      void handleApproveAddon(addon, t);
    });
    safeAppendChild(actionsRow, confirmBtn);
    const cancelBtn = createEl('button', 'ah-btn', t.cancel);
    safeSetAttribute(cancelBtn, 'type', 'button');
    safeSetAttribute(cancelBtn, 'data-ah-approve-cancel', addon.pluginId);
    cancelBtn.disabled = isTrustPending;
    onTrusted(cancelBtn, 'click', () => {
      confirmTrustPluginId = null;
      renderPanel();
    });
    safeAppendChild(actionsRow, cancelBtn);
    safeAppendChild(box, actionsRow);
    return box;
  }

  function buildRevokeReviewStrip(addon, t) {
    const isTrustPending = pendingTrustIds.has(addon.pluginId);
    const box = createEl('div', 'ah-trust-confirm ah-trust-confirm--revoke');
    safeSetAttribute(box, 'data-ah-revoke-confirm-box', addon.pluginId);
    const actionsRow = createEl('div', 'ah-trust-confirm-actions');
    const confirmBtn = createEl(
      'button',
      'ah-btn ah-btn-danger',
      isTrustPending ? t.revokingTrust : t.confirmRevokeTrust
    );
    safeSetAttribute(confirmBtn, 'type', 'button');
    safeSetAttribute(confirmBtn, 'data-ah-revoke-confirm', addon.pluginId);
    confirmBtn.disabled = isTrustPending;
    onTrusted(confirmBtn, 'click', () => {
      void handleRevokeAddon(addon, t);
    });
    safeAppendChild(actionsRow, confirmBtn);
    const cancelBtn = createEl('button', 'ah-btn', t.cancel);
    safeSetAttribute(cancelBtn, 'type', 'button');
    safeSetAttribute(cancelBtn, 'data-ah-revoke-cancel', addon.pluginId);
    cancelBtn.disabled = isTrustPending;
    onTrusted(cancelBtn, 'click', () => {
      confirmRevokePluginId = null;
      renderPanel();
    });
    safeAppendChild(actionsRow, cancelBtn);
    safeAppendChild(box, actionsRow);
    return box;
  }

  function createBadge(text, variant, withDot = false) {
    const badge = createEl('span', `ah-badge ah-badge--${variant}`);
    if (withDot) {
      safeAppendChild(badge, createEl('span', 'ah-badge-dot'));
    }
    safeAppendChild(badge, safeCreateTextNode(String(text)));
    return badge;
  }

  function renderPanel() {
    if (!shadowRoot) return;
    const lang = getLanguage();
    const t = COPY[lang] || COPY.en;

    while (shadowRoot.firstChild) {
      safeRemoveChild(shadowRoot, shadowRoot.firstChild);
    }

    const styleEl = safeCreateElement('style');
    styleEl.textContent = PANEL_CSS;
    safeAppendChild(shadowRoot, styleEl);

    const root = createEl('div', 'ah-root');
    safeAppendChild(shadowRoot, root);

    // 1. Header
    const header = createEl('div', 'ah-header');
    const titleWrap = createEl('div', 'ah-title-wrap');
    safeAppendChild(titleWrap, createEl('h2', 'ah-title', t.title));
    safeAppendChild(titleWrap, createEl('p', 'ah-subtitle', t.subtitle));
    safeAppendChild(header, titleWrap);

    const actions = createEl('div', 'ah-header-actions');
    if (lastState && lastState.host) {
      safeAppendChild(actions, 
        createEl('span', 'ah-meta-pill', `${t.hostLabel} v${lastState.host.version || '3.0.1'}`)
      );
      if (lastState.host.buildSha8) {
        safeAppendChild(actions, createEl('span', 'ah-meta-pill', `${t.buildLabel} ${lastState.host.buildSha8}`));
      }
    }
    const langGroup = createEl('div', 'ah-lang-switch');
    safeSetAttribute(langGroup, 'role', 'group');
    safeSetAttribute(langGroup, 'aria-label', t.langSwitchAria);
    safeSetAttribute(langGroup, 'data-ah-control', 'language-switch');
    const langDefs = [
      { code: 'ko', label: t.langKo },
      { code: 'en', label: t.langEn },
    ];
    for (let i = 0; i < langDefs.length; i += 1) {
      const def = langDefs[i];
      const lBtn = createEl('button', 'ah-lang-btn', def.label);
      safeSetAttribute(lBtn, 'type', 'button');
      safeSetAttribute(lBtn, 'data-ah-lang', def.code);
      safeSetAttribute(lBtn, 'aria-pressed', lang === def.code ? 'true' : 'false');
      onTrusted(lBtn, 'click', () => {
        setLanguage(def.code);
      });
      safeAppendChild(langGroup, lBtn);
    }
    safeAppendChild(actions, langGroup);

    const refreshBtn = createEl('button', 'ah-btn', isLoading ? t.refreshing : t.refresh);
    safeSetAttribute(refreshBtn, 'type', 'button');
    refreshBtn.disabled = isLoading;
    onTrusted(refreshBtn, 'click', () => {
      void refresh();
    });
    safeAppendChild(actions, refreshBtn);
    safeAppendChild(header, actions);
    safeAppendChild(root, header);

    if (lastError) {
      const errBanner = createEl('div', 'ah-banner ah-banner--error', lastError);
      safeSetAttribute(errBanner, 'role', 'alert');
      safeAppendChild(root, errBanner);
    } else if (flashMessage) {
      const okBanner = createEl('div', 'ah-banner ah-banner--ok', flashMessage);
      safeSetAttribute(okBanner, 'role', 'status');
      safeAppendChild(root, okBanner);
    }

    if (!lastState) {
      safeAppendChild(root, createEl('div', 'ah-empty', isLoading ? t.loading : t.loadError));
      return;
    }

    const summary = lastState.summary || {
      totalCount: 0,
      desktopActiveCount: 0,
      remoteEligibleCount: 0,
      remoteEnabledCount: 0,
    };
    const bundle = lastState.remoteBundle || {
      built: false,
      needsRebuild: true,
      buildSha8: null,
      buildCommand: 'addon-host --build-remote',
      hasBookmarklet: false,
      bookmarkletText: null,
    };

    // 2. Summary cards
    const summaryGrid = createEl('div', 'ah-summary-grid');

    const statDesktop = createEl('div', 'ah-stat-card');
    safeAppendChild(statDesktop, createEl('div', 'ah-stat-label', t.summaryDesktop));
    const desktopRow = createEl('div', 'ah-stat-value-row');
    safeAppendChild(desktopRow, 
      createEl('span', 'ah-stat-value ah-stat-value--ok', `${summary.desktopActiveCount} / ${summary.totalCount}`)
    );
    safeAppendChild(statDesktop, desktopRow);
    safeAppendChild(statDesktop, createEl('div', 'ah-stat-sub', `${t.summaryDesktopSub}: ${summary.totalCount}`));
    safeAppendChild(summaryGrid, statDesktop);

    const statRemote = createEl('div', 'ah-stat-card');
    safeAppendChild(statRemote, createEl('div', 'ah-stat-label', t.summaryRemote));
    const remoteRow = createEl('div', 'ah-stat-value-row');
    safeAppendChild(remoteRow, 
      createEl('span', 'ah-stat-value', `${summary.remoteEnabledCount} / ${summary.remoteEligibleCount}`)
    );
    safeAppendChild(statRemote, remoteRow);
    safeAppendChild(statRemote, createEl('div', 'ah-stat-sub', `${t.summaryRemoteSub}: ${summary.remoteEligibleCount}`));
    safeAppendChild(summaryGrid, statRemote);

    const statBundle = createEl('div', 'ah-stat-card');
    safeAppendChild(statBundle, createEl('div', 'ah-stat-label', t.summaryBundle));
    const bundleRow = createEl('div', 'ah-stat-value-row');
    const bundleLabel = !bundle.built
      ? t.bundleNotBuilt
      : bundle.needsRebuild
        ? t.bundleNeedsRebuild
        : t.bundleUpToDate;
    const bundleValueClass = !bundle.built || bundle.needsRebuild ? 'ah-stat-value ah-stat-value--warn' : 'ah-stat-value ah-stat-value--ok';
    safeAppendChild(bundleRow, createEl('span', bundleValueClass, bundleLabel));
    safeAppendChild(statBundle, bundleRow);
    safeAppendChild(statBundle, 
      createEl('div', 'ah-stat-sub', bundle.buildSha8 ? `SHA ${bundle.buildSha8}` : 'remote-dist')
    );
    safeAppendChild(summaryGrid, statBundle);

    safeAppendChild(root, summaryGrid);

    // 3. Addon list
    const registeredPages =
      settingsPageCoordinator && typeof settingsPageCoordinator.listSettingsPages === 'function'
        ? settingsPageCoordinator.listSettingsPages()
        : [];
    const pagesByPlugin = new Map();
    for (let p = 0; p < registeredPages.length; p += 1) {
      const pg = registeredPages[p];
      if (!pg || !pg.pluginId) continue;
      if (!pagesByPlugin.has(pg.pluginId)) pagesByPlugin.set(pg.pluginId, []);
      pagesByPlugin.get(pg.pluginId).push(pg);
    }
    const renderedPageKeys = new Set();

    appendGitHubInstallCard(root, t);

    safeAppendChild(root, createEl('h3', 'ah-section-title', t.sectionAddons));
    const addons = Array.isArray(lastState.addons) ? lastState.addons : [];
    if (addons.length === 0) {
      const empty = createEl('div', 'ah-empty');
      safeAppendChild(empty, createEl('div', 'ah-empty-title', t.emptyTitle));
      safeAppendChild(empty, createEl('div', 'ah-empty-body', t.emptyBody));
      safeAppendChild(root, empty);
    } else {
      const list = createEl('div', 'ah-addon-list');
      for (let i = 0; i < addons.length; i += 1) {
        const addon = addons[i];
        const card = createEl('div', 'ah-addon-card');
        safeSetAttribute(card, 'data-plugin-id', addon.pluginId);

        const main = createEl('div', 'ah-addon-main');
        const top = createEl('div', 'ah-addon-top');
        safeAppendChild(top, createEl('span', 'ah-addon-name', addon.displayName || addon.pluginId));
        safeAppendChild(top, createEl('span', 'ah-addon-ver', `v${addon.version || '0.0.0'}`));
        if (addon.displayName && addon.displayName !== addon.pluginId) {
          safeAppendChild(top, createEl('span', 'ah-addon-id', addon.pluginId));
        }
        safeAppendChild(main, top);

        const badges = createEl('div', 'ah-badge-row');
        if (addon.desktopStatus === 'active') {
          safeAppendChild(badges, createBadge(t.statusActive, 'ok', true));
        } else if (addon.desktopStatus === 'disabled') {
          safeAppendChild(badges, createBadge(t.statusDisabled, 'neutral', true));
        } else if (addon.desktopStatus === 'rejected') {
          safeAppendChild(badges, createBadge(t.statusRejected, 'err', true));
        } else if (addon.desktopStatus === 'failed') {
          safeAppendChild(badges, createBadge(t.statusFailed, 'err', true));
        } else {
          safeAppendChild(badges, createBadge(t.statusPending, 'warn', true));
        }

        if (addon.trustLevel === 'trusted') {
          safeAppendChild(badges, 
            createBadge(addon.trustApproved ? t.trustApproved : t.trustUnapproved, addon.trustApproved ? 'neutral' : 'warn')
          );
        } else {
          safeAppendChild(badges, createBadge(t.trustRestricted, 'neutral'));
        }

        const caps = Array.isArray(addon.capabilities) ? addon.capabilities : [];
        if (caps.includes('renderer')) safeAppendChild(badges, createBadge(t.capRenderer, 'neutral'));
        if (caps.includes('mainHook')) safeAppendChild(badges, createBadge(t.capMainHook, 'neutral'));
        if (addon.hasSettingsBridge) safeAppendChild(badges, createBadge(t.capSettings, 'neutral'));
        if (addon.hasConfigBridge) safeAppendChild(badges, createBadge(t.capConfig, 'neutral'));
        safeAppendChild(main, badges);
        safeAppendChild(card, main);

        // Right control: Plugin Settings Page button(s) + Trust Approve/Revoke + Remote Web visibility toggle
        const ctrl = createEl('div', 'ah-addon-control');
        const pluginPages = pagesByPlugin.get(addon.pluginId) || [];
        const canApprove =
          addon.trustLevel === 'trusted' &&
          addon.trustApproved === false &&
          typeof hostBridge?.approveAddonTrust === 'function';
        const canRevoke =
          addon.trustLevel === 'trusted' &&
          addon.trustApproved === true &&
          typeof hostBridge?.revokeAddonTrust === 'function';
        const hasSettingsBtns =
          pluginPages.length > 0 && settingsPageCoordinator && typeof settingsPageCoordinator.openSettingsPage === 'function';
        if (hasSettingsBtns || canApprove || canRevoke) {
          const actionRow = createEl('div', 'ah-addon-actions');
          if (hasSettingsBtns) {
            for (let j = 0; j < pluginPages.length; j += 1) {
              const page = pluginPages[j];
              const pageKey = `${addon.pluginId}:${page.id}`;
              renderedPageKeys.add(pageKey);
              const btnLabel = pluginPages.length === 1 ? t.openSettings : page.title;
              const openBtn = createEl('button', 'ah-btn ah-btn-primary', btnLabel);
              safeSetAttribute(openBtn, 'type', 'button');
              safeSetAttribute(openBtn, 'title', page.title);
              safeSetAttribute(openBtn, 'aria-label', page.title);
              safeSetAttribute(openBtn, 'data-ah-settings-page', pageKey);
              onTrusted(openBtn, 'click', () => {
                settingsPageCoordinator.openSettingsPage(addon.pluginId, page.id);
              });
              safeAppendChild(actionRow, openBtn);
            }
          }
          if (canApprove) {
            const isTrustPending = pendingTrustIds.has(addon.pluginId);
            const appBtn = createEl('button', 'ah-btn ah-btn-warn', isTrustPending ? t.approvingTrust : t.approveTrust);
            safeSetAttribute(appBtn, 'type', 'button');
            safeSetAttribute(appBtn, 'data-ah-approve-trust', addon.pluginId);
            appBtn.disabled = isTrustPending;
            onTrusted(appBtn, 'click', () => {
              confirmTrustPluginId = confirmTrustPluginId === addon.pluginId ? null : addon.pluginId;
              confirmRevokePluginId = null;
              renderPanel();
            });
            safeAppendChild(actionRow, appBtn);
          } else if (canRevoke) {
            const isTrustPending = pendingTrustIds.has(addon.pluginId);
            const revBtn = createEl('button', 'ah-btn', isTrustPending ? t.revokingTrust : t.revokeTrust);
            safeSetAttribute(revBtn, 'type', 'button');
            safeSetAttribute(revBtn, 'data-ah-revoke-trust', addon.pluginId);
            revBtn.disabled = isTrustPending;
            onTrusted(revBtn, 'click', () => {
              confirmRevokePluginId = confirmRevokePluginId === addon.pluginId ? null : addon.pluginId;
              confirmTrustPluginId = null;
              renderPanel();
            });
            safeAppendChild(actionRow, revBtn);
          }
          safeAppendChild(ctrl, actionRow);
        }
        const toggleRow = createEl('div', 'ah-toggle-row');
        const toggleLabel = createEl('span', 'ah-toggle-label', t.remoteToggleLabel);
        safeAppendChild(toggleRow, toggleLabel);

        const isPending = pendingToggleIds.has(addon.pluginId);
        const switchBtn = createEl('button', 'ah-switch');
        safeSetAttribute(switchBtn, 'type', 'button');
        safeSetAttribute(switchBtn, 'role', 'switch');
        safeSetAttribute(switchBtn, 'aria-label', `${addon.displayName || addon.pluginId} ${t.remoteToggleLabel}`);
        safeSetAttribute(switchBtn, 'aria-checked', addon.remoteEnabled ? 'true' : 'false');
        safeSetAttribute(switchBtn, 'data-remote-toggle', addon.pluginId);
        if (isPending) safeSetAttribute(switchBtn, 'aria-busy', 'true');
        switchBtn.disabled = !addon.remoteToggleable || isPending;
        safeAppendChild(switchBtn, createEl('span', 'ah-switch-thumb'));

        if (addon.remoteToggleable) {
          onTrusted(switchBtn, 'click', () => {
            void handleToggleRemote(addon, !addon.remoteEnabled, t);
          });
        }
        safeAppendChild(toggleRow, switchBtn);
        safeAppendChild(ctrl, toggleRow);

        const hintText = addon.remoteToggleable
          ? addon.remoteEnabled
            ? t.remoteToggleOn
            : t.remoteToggleOff
          : resolveRemoteReasonLabel(addon.remoteBlockedReason, t);
        safeAppendChild(ctrl, createEl('div', 'ah-toggle-hint', hintText));
        safeAppendChild(card, ctrl);

        if (addon.trustLevel === 'trusted' && addon.trustApproved === false && confirmTrustPluginId === addon.pluginId) {
          safeAppendChild(card, buildTrustReviewStrip(addon, t));
        } else if (addon.trustLevel === 'trusted' && addon.trustApproved === true && confirmRevokePluginId === addon.pluginId) {
          safeAppendChild(card, buildRevokeReviewStrip(addon, t));
        }

        safeAppendChild(list, card);
      }
      safeAppendChild(root, list);
    }

    const extraPages = registeredPages.filter((pg) => pg && !renderedPageKeys.has(`${pg.pluginId}:${pg.id}`));
    if (extraPages.length > 0 && settingsPageCoordinator && typeof settingsPageCoordinator.openSettingsPage === 'function') {
      safeAppendChild(root, createEl('h3', 'ah-section-title', t.sectionPluginPages));
      const extraBar = createEl('div', 'ah-plugin-pages-bar');
      for (let e = 0; e < extraPages.length; e += 1) {
        const pg = extraPages[e];
        const pageKey = `${pg.pluginId}:${pg.id}`;
        const btn = createEl('button', 'ah-btn ah-btn-primary', pg.title);
        safeSetAttribute(btn, 'type', 'button');
        safeSetAttribute(btn, 'data-ah-settings-page', pageKey);
        onTrusted(btn, 'click', () => {
          settingsPageCoordinator.openSettingsPage(pg.pluginId, pg.id);
        });
        safeAppendChild(extraBar, btn);
      }
      safeAppendChild(root, extraBar);
    }

    // 3.5 Native Host Remote Bridge Card
    const rb = lastState.remoteBridge && typeof lastState.remoteBridge === 'object' ? lastState.remoteBridge : null;
    if (rb) {
      if (!bridgeDraft) {
        bridgeDraft = {
          port: String(rb.port || 19384),
          bindHost: rb.bindHost || '127.0.0.1',
          publicUrl: rb.publicUrl || '',
        };
      }
      const bridgeCard = createEl('div', 'ah-sync-card');
      safeSetAttribute(bridgeCard, 'data-ah-section', 'remote-bridge');
      const bridgeHead = createEl('div', 'ah-sync-head');
      safeAppendChild(bridgeHead, createEl('h3', 'ah-sync-title', t.bridgeTitle));

      const bridgeHeadRight = createEl('div', 'ah-toggle-row');
      const statusText = rb.running
        ? `${t.bridgeStatusRunning} · :${rb.listeningPort || rb.port}`
        : t.bridgeStatusStopped;
      safeAppendChild(bridgeHeadRight, createBadge(statusText, rb.running ? 'ok' : 'neutral', true));

      const bridgeSwitch = createEl('button', 'ah-switch');
      safeSetAttribute(bridgeSwitch, 'type', 'button');
      safeSetAttribute(bridgeSwitch, 'role', 'switch');
      safeSetAttribute(bridgeSwitch, 'aria-label', t.bridgeToggleLabel);
      safeSetAttribute(bridgeSwitch, 'aria-checked', rb.enabled ? 'true' : 'false');
      safeSetAttribute(bridgeSwitch, 'data-ah-bridge-toggle', '1');
      bridgeSwitch.disabled = bridgeBusy || typeof hostBridge.configureRemoteBridge !== 'function';
      safeAppendChild(bridgeSwitch, createEl('span', 'ah-switch-thumb'));
      onTrusted(bridgeSwitch, 'click', () => {
        const nextPort = Number(bridgeDraft.port);
        void handleConfigureBridge(
          {
            enabled: !rb.enabled,
            bindHost: bridgeDraft.bindHost,
            ...(Number.isInteger(nextPort) ? { port: nextPort } : {}),
            publicUrl: bridgeDraft.publicUrl,
          },
          t
        );
      });
      safeAppendChild(bridgeHeadRight, bridgeSwitch);
      safeAppendChild(bridgeHead, bridgeHeadRight);
      safeAppendChild(bridgeCard, bridgeHead);

      safeAppendChild(bridgeCard, createEl('p', 'ah-sync-desc', t.bridgeDesc));
      if (rb.error) {
        const bErr = createEl('div', 'ah-banner ah-banner--error', String(rb.error));
        safeAppendChild(bridgeCard, bErr);
      }

      const formGrid = createEl('div', 'ah-bridge-grid');

      const portField = createEl('label', 'ah-field');
      safeAppendChild(portField, createEl('span', 'ah-field-label', t.bridgePortLabel));
      const portInput = createEl('input', 'ah-input');
      safeSetAttribute(portInput, 'type', 'number');
      safeSetAttribute(portInput, 'min', '1024');
      safeSetAttribute(portInput, 'max', '65535');
      safeSetAttribute(portInput, 'data-ah-bridge-port', '1');
      portInput.value = bridgeDraft.port;
      onTrusted(portInput, 'input', () => {
        bridgeDraft.port = String(portInput.value || '').trim();
      });
      safeAppendChild(portField, portInput);
      safeAppendChild(formGrid, portField);

      const bindField = createEl('label', 'ah-field');
      safeAppendChild(bindField, createEl('span', 'ah-field-label', t.bridgeBindLabel));
      const bindSelect = createEl('select', 'ah-select');
      safeSetAttribute(bindSelect, 'data-ah-bridge-bind', '1');
      const optLocal = createEl('option', null, t.bridgeBindLocal);
      optLocal.value = '127.0.0.1';
      const optAll = createEl('option', null, t.bridgeBindAll);
      optAll.value = '0.0.0.0';
      safeAppendChild(bindSelect, optLocal);
      safeAppendChild(bindSelect, optAll);
      bindSelect.value = bridgeDraft.bindHost === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
      onTrusted(bindSelect, 'change', () => {
        bridgeDraft.bindHost = bindSelect.value === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
      });
      safeAppendChild(bindField, bindSelect);
      safeAppendChild(formGrid, bindField);

      const pubField = createEl('label', 'ah-field ah-field--full');
      safeAppendChild(pubField, createEl('span', 'ah-field-label', t.bridgePublicUrlLabel));
      const pubInput = createEl('input', 'ah-input');
      safeSetAttribute(pubInput, 'type', 'url');
      safeSetAttribute(pubInput, 'placeholder', t.bridgePublicUrlPlaceholder);
      safeSetAttribute(pubInput, 'data-ah-bridge-public-url', '1');
      pubInput.value = bridgeDraft.publicUrl;
      onTrusted(pubInput, 'input', () => {
        bridgeDraft.publicUrl = String(pubInput.value || '').trim();
      });
      safeAppendChild(pubField, pubInput);
      safeAppendChild(formGrid, pubField);

      safeAppendChild(bridgeCard, formGrid);

      const bridgeActions = createEl('div', 'ah-delivery-row');
      const saveBridgeBtn = createEl('button', 'ah-btn ah-btn-primary', bridgeBusy ? t.bridgeSaving : t.bridgeSave);
      safeSetAttribute(saveBridgeBtn, 'type', 'button');
      safeSetAttribute(saveBridgeBtn, 'data-ah-bridge-save', '1');
      saveBridgeBtn.disabled = bridgeBusy || typeof hostBridge.configureRemoteBridge !== 'function';
      onTrusted(saveBridgeBtn, 'click', () => {
        const nextPort = Number(bridgeDraft.port);
        void handleConfigureBridge(
          {
            enabled: rb.enabled,
            bindHost: bridgeDraft.bindHost,
            ...(Number.isInteger(nextPort) ? { port: nextPort } : {}),
            publicUrl: bridgeDraft.publicUrl,
          },
          t
        );
      });
      safeAppendChild(bridgeActions, saveBridgeBtn);

      if (rb.hasPairingCode === true && typeof hostBridge.copyRemotePairingCode === 'function') {
        const copyPairBtn = createEl('button', 'ah-btn ah-btn-primary', t.bridgeCopyPairing);
        safeSetAttribute(copyPairBtn, 'type', 'button');
        safeSetAttribute(copyPairBtn, 'data-ah-bridge-copy-pairing', '1');
        onTrusted(copyPairBtn, 'click', () => {
          void handleCopyPairingCode(copyPairBtn, t);
        });
        safeAppendChild(bridgeActions, copyPairBtn);
      }

      if (typeof hostBridge.rotateRemoteBridgeToken === 'function') {
        const rotateBtn = createEl('button', 'ah-btn', t.bridgeRotateToken);
        safeSetAttribute(rotateBtn, 'type', 'button');
        safeSetAttribute(rotateBtn, 'data-ah-bridge-rotate-token', '1');
        rotateBtn.disabled = bridgeBusy;
        onTrusted(rotateBtn, 'click', () => {
          void handleRotateBridgeToken(t);
        });
        safeAppendChild(bridgeActions, rotateBtn);
      }
      safeAppendChild(bridgeCard, bridgeActions);

      if (rb.connectUrl) {
        const maskedHint = `${t.bridgePairingLabel}: ${rb.connectUrl}${rb.tokenHint ? ` · token ${rb.tokenHint}` : ''}`;
        safeAppendChild(bridgeCard, createEl('p', 'ah-install-guide', maskedHint));
      }

      safeAppendChild(root, bridgeCard);
    }

    // 4. Remote Web Bundle Sync Footer
    const needsAttention = !bundle.built || bundle.needsRebuild;
    const syncCard = createEl('div', needsAttention ? 'ah-sync-card ah-sync-card--warn' : 'ah-sync-card');
    const syncHead = createEl('div', 'ah-sync-head');
    const syncTitleText = !bundle.built
      ? t.syncTitleNotBuilt
      : bundle.needsRebuild
        ? t.syncTitleNeedsRebuild
        : t.syncTitleUpToDate;
    safeAppendChild(syncHead, createEl('h3', 'ah-sync-title', syncTitleText));
    safeAppendChild(syncHead, createBadge(bundleLabel, needsAttention ? 'warn' : 'ok', true));
    safeAppendChild(syncCard, syncHead);

    const syncDescText = !bundle.built
      ? t.syncDescNotBuilt
      : bundle.needsRebuild
        ? t.syncDescNeedsRebuild
        : t.syncDescUpToDate;
    safeAppendChild(syncCard, createEl('p', 'ah-sync-desc', syncDescText));

    const cmdRow = createEl('div', 'ah-cmd-row');
    const buildCmd = bundle.buildCommand || 'addon-host --build-remote';
    safeAppendChild(cmdRow, createEl('code', 'ah-cmd-code', buildCmd));

    if (typeof hostBridge.rebuildRemoteBundle === 'function' && bundle.canRebuildInApp !== false) {
      const rebuildBtn = createEl(
        'button',
        needsAttention ? 'ah-btn ah-btn-primary' : 'ah-btn',
        rebuildBusy ? t.rebuilding : t.rebuildNow
      );
      safeSetAttribute(rebuildBtn, 'type', 'button');
      safeSetAttribute(rebuildBtn, 'data-ah-action', 'rebuild-bundle');
      rebuildBtn.disabled = rebuildBusy;
      onTrusted(rebuildBtn, 'click', () => {
        void handleRebuildBundle(t);
      });
      safeAppendChild(cmdRow, rebuildBtn);
    }

    const copyCmdBtn = createEl('button', needsAttention && typeof hostBridge.rebuildRemoteBundle !== 'function' ? 'ah-btn ah-btn-primary' : 'ah-btn', t.copyCommand);
    safeSetAttribute(copyCmdBtn, 'type', 'button');
    safeSetAttribute(copyCmdBtn, 'data-ah-action', 'copy-command');
    onTrusted(copyCmdBtn, 'click', () => {
      void copyText(buildCmd, copyCmdBtn, t);
    });
    safeAppendChild(cmdRow, copyCmdBtn);
    safeAppendChild(syncCard, cmdRow);

    const canCopyExtension = Boolean(
      bundle.built && bundle.hasExtension && typeof bundle.extensionDir === 'string' && bundle.extensionDir.length > 0
    );
    const canCopyUserscript = Boolean(
      bundle.built && bundle.hasUserscript && typeof bundle.userscriptPath === 'string' && bundle.userscriptPath.length > 0
    );
    const canCopyServeCommand = Boolean(
      canCopyUserscript && typeof bundle.serveCommand === 'string' && bundle.serveCommand.length > 0
    );
    const canCopyBookmarklet = Boolean(
      typeof bundle.bookmarkletText === 'string' &&
        bundle.bookmarkletText.length > 0 &&
        (bundle.bookmarkletRunnable === true ||
          (bundle.bookmarkletRunnable === undefined &&
            bundle.hasBookmarklet === true &&
            bundle.bookmarkletText.length <= 65536))
    );

    if (canCopyUserscript || canCopyServeCommand || canCopyExtension || canCopyBookmarklet) {
      const deliveryRow = createEl('div', 'ah-delivery-row');
      if (canCopyUserscript) {
        const copyUserBtn = createEl(
          'button',
          !needsAttention ? 'ah-btn ah-btn-primary' : 'ah-btn',
          t.copyUserscriptPath
        );
        safeSetAttribute(copyUserBtn, 'type', 'button');
        safeSetAttribute(copyUserBtn, 'data-ah-action', 'copy-userscript-path');
        onTrusted(copyUserBtn, 'click', () => {
          void copyText(bundle.userscriptPath, copyUserBtn, t);
        });
        safeAppendChild(deliveryRow, copyUserBtn);
      }
      if (canCopyServeCommand) {
        const copyServeBtn = createEl('button', 'ah-btn', t.copyServeCommand);
        safeSetAttribute(copyServeBtn, 'type', 'button');
        safeSetAttribute(copyServeBtn, 'data-ah-action', 'copy-serve-command');
        onTrusted(copyServeBtn, 'click', () => {
          void copyText(bundle.serveCommand, copyServeBtn, t);
        });
        safeAppendChild(deliveryRow, copyServeBtn);
      }
      if (canCopyExtension) {
        const copyExtBtn = createEl(
          'button',
          !needsAttention && !canCopyUserscript ? 'ah-btn ah-btn-primary' : 'ah-btn',
          t.copyExtensionPath
        );
        safeSetAttribute(copyExtBtn, 'type', 'button');
        safeSetAttribute(copyExtBtn, 'data-ah-action', 'copy-extension-path');
        onTrusted(copyExtBtn, 'click', () => {
          void copyText(bundle.extensionDir, copyExtBtn, t);
        });
        safeAppendChild(deliveryRow, copyExtBtn);
      }
      if (canCopyBookmarklet) {
        const copyBmBtn = createEl('button', 'ah-btn', t.copyBookmarklet);
        safeSetAttribute(copyBmBtn, 'type', 'button');
        safeSetAttribute(copyBmBtn, 'data-ah-action', 'copy-bookmarklet');
        onTrusted(copyBmBtn, 'click', () => {
          void copyText(bundle.bookmarkletText, copyBmBtn, t);
        });
        safeAppendChild(deliveryRow, copyBmBtn);
      }
      safeAppendChild(syncCard, deliveryRow);
    }

    if (canCopyUserscript) {
      safeAppendChild(syncCard, createEl('p', 'ah-install-guide', t.userscriptGuide));
    } else if (canCopyExtension) {
      safeAppendChild(syncCard, createEl('p', 'ah-install-guide', t.extensionGuide));
    }

    safeAppendChild(root, syncCard);
  }

  function refresh() {
    if (disposed || typeof hostBridge?.getHostAdminState !== 'function') {
      return makeResolvedPromise({ ok: false, reason: 'ERR_HOST_ADMIN_UNAVAILABLE' });
    }
    const lang = getLanguage();
    const t = COPY[lang] || COPY.en;
    isLoading = true;
    lastError = null;
    if (isOpen) renderPanel();
    const finish = () => {
      isLoading = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.getHostAdminState(),
      (res) => {
        if (res?.ok === true) {
          lastState = res;
          bridgeDraft = null;
        } else {
          lastError = formatErrDetail(t.loadError, res?.reason);
        }
        finish();
        return res;
      },
      (err) => {
        lastError = formatErrDetail(t.loadError, err?.message);
        finish();
        return { ok: false, reason: err?.message || String(err) };
      }
    );
  }

  function closePluginPane({ restoreNative = true } = {}) {
    if (!activePluginPageKey && !activePluginCloseFn && !pluginPaneHostElement) return false;
    const closer = activePluginCloseFn;
    activePluginCloseFn = null;
    activePluginPageKey = null;
    updatePluginNavVisualState(null);
    if (pluginShadowRoot) {
      while (pluginShadowRoot.firstChild) safeRemoveChild(pluginShadowRoot, pluginShadowRoot.firstChild);
    }
    if (pluginPaneHostElement && pluginPaneHostElement.style) {
      pluginPaneHostElement.style.display = 'none';
    }
    if (typeof closer === 'function') {
      try {
        closer();
      } catch (_err) {}
    }
    if (restoreNative && !isOpen) {
      restoreNativeActiveSiblings();
      lastActiveTheme = null;
      restoreNativeContentChildren();
    }
    return true;
  }

  function canMountInline() {
    return Boolean(!disposed && mountedContentPane && mountedContentPane.isConnected);
  }

  function mountInlinePage({ pluginMeta, pageId, key, title, kind, spec, showLocaleSwitch = true, onClosed }) {
    if (!canMountInline()) return null;

    closePanel({ restoreNative: false });
    closePluginPane({ restoreNative: false });

    const activeTheme = ensureNativeSuppressed();
    hideOtherContentChildren();

    if (!pluginPaneHostElement || pluginPaneHostElement.parentElement !== mountedContentPane) {
      pluginPaneHostElement = safeCreateElement('div');
      safeSetAttribute(pluginPaneHostElement, PLUGIN_PANE_ATTR, 'true');
      applyShieldAttributes(pluginPaneHostElement, extraNoTranslateAttributes, safeSetAttribute);
      pluginPaneHostElement.style.width = '100%';
      pluginPaneHostElement.style.height = '100%';
      pluginPaneHostElement.style.overflow = 'hidden';
      pluginShadowRoot =
        domPrims.hasNativeDom || typeof pluginPaneHostElement.attachShadow === 'function'
          ? safeAttachShadow(pluginPaneHostElement, 'open')
          : pluginPaneHostElement;
      safeAppendChild(mountedContentPane, pluginPaneHostElement);
    }
    safeSetAttribute(pluginPaneHostElement, 'data-addon-host-owner', pluginMeta.pluginId);
    safeSetAttribute(pluginPaneHostElement, 'data-addon-host-settings-page', key);
    safeSetAttribute(pluginPaneHostElement, 'data-ag-surface-mode', 'inline-settings');

    while (pluginShadowRoot.firstChild) {
      safeRemoveChild(pluginShadowRoot, pluginShadowRoot.firstChild);
    }

    const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(themeAndI18n.getSnapshot().mode) : '';
    const styleEl = safeCreateElement('style');
    styleEl.textContent = `${tokenCss}\n${SCHEMA_UI_CSS}\n${INLINE_PLUGIN_PANE_CSS}`;
    safeAppendChild(pluginShadowRoot, styleEl);

    const isCanvas = kind === 'canvas';
    const pageWrap = createEl('div', isCanvas ? 'ag-inline-page ag-inline-page--canvas' : 'ag-inline-page');
    const header = createEl('div', isCanvas ? 'ag-inline-header ag-inline-header--compact' : 'ag-inline-header');
    let titleEl = null;
    if (!isCanvas) {
      titleEl = createEl('h2', 'ag-inline-title', title);
      safeAppendChild(header, titleEl);
    }
    const headerActions = createEl('div', 'ag-inline-header-actions');
    const badge = createEl('span', 'ag-ui-attribution', `Addon: ${String(pluginMeta.displayName || pluginMeta.pluginId)}`);
    safeSetAttribute(badge, 'data-addon-host-attribution', '1');
    safeAppendChild(headerActions, badge);

    let localeSwitch = null;
    if (showLocaleSwitch !== false && themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
      localeSwitch = createHeaderLocaleSwitch(doc, themeAndI18n);
      safeAppendChild(headerActions, localeSwitch.element);
    }
    safeAppendChild(header, headerActions);
    safeAppendChild(pageWrap, header);

    const bodyEl = createEl('div', 'ag-inline-body');
    safeAppendChild(pageWrap, bodyEl);
    safeAppendChild(pluginShadowRoot, pageWrap);

    let closed = false;
    let schemaController = null;
    let unsubTitleLocale = null;
    if (titleEl && spec && typeof spec.getTitle === 'function' && themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      try {
        unsubTitleLocale = themeAndI18n.onLocaleDidChange(() => {
          if (closed || !titleEl) return;
          try {
            const nextTitle = spec.getTitle();
            if (typeof nextTitle === 'string' && nextTitle.trim()) {
              titleEl.textContent = nextTitle.trim();
            }
          } catch (_e) {}
        });
      } catch (_e) {
        unsubTitleLocale = null;
      }
    }

    const notifyClosedOnce = () => {
      if (closed) return;
      closed = true;
      if (typeof unsubTitleLocale === 'function') {
        try {
          unsubTitleLocale();
        } catch (_e) {}
        unsubTitleLocale = null;
      }
      if (localeSwitch && typeof localeSwitch.dispose === 'function') {
        try {
          localeSwitch.dispose();
        } catch (_e) {}
        localeSwitch = null;
      }
      if (typeof onClosed === 'function') {
        try {
          onClosed();
        } catch (_e) {}
      }
      if (spec && typeof spec.onClose === 'function') {
        try {
          spec.onClose();
        } catch (_e) {}
      }
    };

    const handle = Object.freeze({
      kind: 'inline-settings',
      surfaceMode: 'inline-settings',
      element: pluginPaneHostElement,
      bodyEl,
      attributionBadge: badge,
      getPlacement: () => null,
      reposition: () => null,
      update(nextTree, nextState) {
        if (closed || !schemaController) return;
        schemaController.update(nextTree, nextState);
      },
      setTitle(nextTitle) {
        if (!closed && titleEl && typeof nextTitle === 'string') {
          titleEl.textContent = nextTitle;
        }
      },
      getState: () => (schemaController ? schemaController.getState() : null),
      getElementById: (nodeId) => (schemaController ? schemaController.getElementById(nodeId) : null),
      close() {
        if (closed) return false;
        if (activePluginPageKey === key) {
          closePluginPane({ restoreNative: true });
        } else {
          notifyClosedOnce();
        }
        return true;
      },
    });

    activePluginPageKey = key;
    activePluginCloseFn = notifyClosedOnce;
    pluginPaneHostElement.style.display = 'block';
    updateNavVisualState(false);
    updatePluginNavVisualState(key, activeTheme);

    if (!isCanvas) {
      const tree = typeof spec.getSchema === 'function' ? spec.getSchema() : spec.schema;
      const state = typeof spec.getState === 'function' ? spec.getState() : spec.state || {};
      schemaController = createSchemaUiController(doc, bodyEl, {
        tree,
        state,
        onChange: spec.onChange || null,
        onAction: spec.onAction || null,
      });
    } else if (typeof spec.render === 'function') {
      spec.render(bodyEl, handle);
    }

    return handle;
  }

  function openPanel() {
    if (disposed || !mountedContentPane) return false;
    closePluginPane({ restoreNative: false });
    const activeTheme = ensureNativeSuppressed();
    hideOtherContentChildren();

    if (!paneHostElement || paneHostElement.parentElement !== mountedContentPane) {
      paneHostElement = safeCreateElement('div');
      safeSetAttribute(paneHostElement, PANE_ATTR, 'true');
      applyShieldAttributes(paneHostElement, extraNoTranslateAttributes, safeSetAttribute);
      paneHostElement.style.width = '100%';
      paneHostElement.style.height = '100%';
      paneHostElement.style.overflow = 'hidden';
      shadowRoot = safeAttachShadow(paneHostElement, 'closed');
      safeAppendChild(mountedContentPane, paneHostElement);
    }
    paneHostElement.style.display = 'block';
    isOpen = true;
    updateNavVisualState(true, activeTheme);
    updatePluginNavVisualState(null);
    renderPanel();
    void refresh();
    return true;
  }

  function closePanel({ restoreNative = true } = {}) {
    if (!isOpen && !paneHostElement) return false;
    isOpen = false;
    updateNavVisualState(false);
    if (paneHostElement && paneHostElement.style) {
      paneHostElement.style.display = 'none';
    }
    if (restoreNative && !activePluginPageKey) {
      restoreNativeActiveSiblings();
      lastActiveTheme = null;
      restoreNativeContentChildren();
    }
    return true;
  }

  function detachNavListeners() {
    if (clickHostElement && listClickHandler) {
      try {
        safeRemoveEventListener(clickHostElement, 'click', listClickHandler, true);
      } catch (_err) {}
    }
    clickHostElement = null;
    listClickHandler = null;
  }

  function buildNavItem(referenceItem, lang) {
    let btn;
    if (referenceItem && typeof referenceItem.cloneNode === 'function') {
      btn = referenceItem.cloneNode(true);
      safeRemoveAttribute(btn, 'id');
      safeRemoveAttribute(btn, 'aria-current');
      safeRemoveAttribute(btn, 'data-state');
      safeRemoveAttribute(btn, 'data-active');
      if (btn.tagName && String(btn.tagName).toUpperCase() === 'BUTTON') {
        safeSetAttribute(btn, 'type', 'button');
      }
      if (typeof btn.querySelectorAll === 'function') {
        const innerBtns = btn.querySelectorAll('button');
        for (let i = 0; i < innerBtns.length; i += 1) {
          safeRemoveAttribute(innerBtns[i], 'id');
          safeSetAttribute(innerBtns[i], 'type', 'button');
        }
      }
      replaceLeafText(btn, getNavLabel(lang), doc, safeCreateElement, safeAppendChild);
    } else {
      btn = safeCreateElement('button');
      safeSetAttribute(btn, 'type', 'button');
      btn.textContent = getNavLabel(lang);
    }

    safeSetAttribute(btn, NAV_ATTR, 'true');
    safeSetAttribute(btn, 'role', 'tab');
    safeSetAttribute(btn, 'aria-selected', 'false');
    applyShieldAttributes(btn, extraNoTranslateAttributes, safeSetAttribute);
    if (btn.style && !btn.style.cursor) {
      btn.style.cursor = 'pointer';
    }

    onTrusted(btn, 'click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      openPanel();
    });

    return btn;
  }

  function findInsertReferenceAfterSettingsGroup(listParent, lastMatchedItem) {
    if (!listParent || !lastMatchedItem || lastMatchedItem.parentElement !== listParent) {
      return null;
    }
    let anchor = lastMatchedItem;
    const siblings = Array.from(listParent.children || []);
    let idx = siblings.indexOf(anchor);
    if (idx === -1) return null;
    // Stay cleanly after any adjacent peer addon slot nav items mounted right after the settings group
    while (idx + 1 < siblings.length) {
      const next = siblings[idx + 1];
      if (
        next &&
        next.getAttribute &&
        (safeGetAttribute(next, 'data-addon-host-slot') || safeGetAttribute(next, 'data-addon-host-owner'))
      ) {
        idx += 1;
        anchor = next;
      } else {
        break;
      }
    }
    return idx + 1 < siblings.length ? siblings[idx + 1] : null;
  }

  function removePluginNavItems() {
    for (let i = 0; i < pluginNavElements.length; i += 1) {
      const el = pluginNavElements[i];
      if (el && el.parentNode && (domPrims.hasNativeDom || typeof el.parentNode.removeChild === 'function')) {
        try {
          safeRemoveChild(el.parentNode, el);
        } catch (_err) {}
      }
    }
    pluginNavElements = [];
  }

  function buildPluginNavItem(referenceItem, page) {
    let btn;
    if (referenceItem && typeof referenceItem.cloneNode === 'function') {
      btn = referenceItem.cloneNode(true);
      safeRemoveAttribute(btn, 'id');
      safeRemoveAttribute(btn, 'aria-current');
      safeRemoveAttribute(btn, 'data-state');
      safeRemoveAttribute(btn, 'data-active');
      if (btn.tagName && String(btn.tagName).toUpperCase() === 'BUTTON') {
        safeSetAttribute(btn, 'type', 'button');
      }
      if (typeof btn.querySelectorAll === 'function') {
        const innerBtns = btn.querySelectorAll('button');
        for (let i = 0; i < innerBtns.length; i += 1) {
          safeRemoveAttribute(innerBtns[i], 'id');
          safeSetAttribute(innerBtns[i], 'type', 'button');
        }
      }
      replaceLeafText(btn, page.title, doc, safeCreateElement, safeAppendChild);
    } else {
      btn = safeCreateElement('button');
      safeSetAttribute(btn, 'type', 'button');
      btn.textContent = page.title;
    }

    const pageKey = `${page.pluginId}:${page.id}`;
    safeSetAttribute(btn, PLUGIN_NAV_ATTR, pageKey);
    safeSetAttribute(btn, 'data-addon-host-owner', page.pluginId);
    safeSetAttribute(btn, 'role', 'tab');
    safeSetAttribute(btn, 'aria-selected', 'false');
    applyShieldAttributes(btn, extraNoTranslateAttributes, safeSetAttribute);
    if (btn.style && !btn.style.cursor) {
      btn.style.cursor = 'pointer';
    }

    onTrusted(btn, 'click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      if (settingsPageCoordinator && typeof settingsPageCoordinator.openSettingsPage === 'function') {
        settingsPageCoordinator.openSettingsPage(page.pluginId, page.id);
      }
    });

    return btn;
  }

  function syncPluginNavItems() {
    if (disposed || !mountedListParent || !mountedListParent.isConnected || !navElement || !navElement.isConnected) {
      return;
    }
    removePluginNavItems();
    if (!settingsPageCoordinator || typeof settingsPageCoordinator.listSettingsPages !== 'function') {
      return;
    }
    const pages = settingsPageCoordinator.listSettingsPages();
    if (!Array.isArray(pages) || pages.length === 0) return;

    let anchor = navElement;
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      if (!page || !page.pluginId || !page.id) continue;
      const btn = buildPluginNavItem(mountedReferenceItem, page);
      const nextSib = anchor.nextSibling || null;
      if (nextSib && (domPrims.hasNativeDom || typeof mountedListParent.insertBefore === 'function')) {
        safeInsertBefore(mountedListParent, btn, nextSib);
      } else if (domPrims.hasNativeDom || typeof mountedListParent.appendChild === 'function') {
        safeAppendChild(mountedListParent, btn);
      }
      pluginNavElements.push(btn);
      anchor = btn;
    }
    if (activePluginPageKey) {
      updatePluginNavVisualState(activePluginPageKey, lastActiveTheme);
    }
  }

  function ensureMount() {
    if (disposed || !doc) return false;

    if (navElement && navElement.isConnected && mountedListParent && mountedListParent.isConnected) {
      const liveLang = getLanguage();
      if (liveLang !== mountedLang) {
        mountedLang = liveLang;
        replaceLeafText(navElement, getNavLabel(liveLang), doc, safeCreateElement, safeAppendChild);
        if (isOpen) renderPanel();
      }
      return true;
    }

    // Previous Settings modal was unmounted; clean stale references
    closePluginPane({ restoreNative: false });
    restoreNativeActiveSiblings();
    lastActiveTheme = null;
    detachNavListeners();
    removePluginNavItems();
    navElement = null;
    navInactiveColor = '';
    paneHostElement = null;
    shadowRoot = null;
    pluginPaneHostElement = null;
    pluginShadowRoot = null;
    mountedListParent = null;
    mountedOuterSidebar = null;
    mountedContentPane = null;
    mountedReferenceItem = null;
    mountedLang = null;
    isOpen = false;

    const found = findSettingsSidebarAndContent();
    if (!found) return false;

    const { listParent, outerSidebar, contentPane, referenceItem, lastMatchedItem } = found;
    const existing = listParent.querySelector ? listParent.querySelector(`[${NAV_ATTR}="true"]`) : null;
    if (existing) {
      navElement = existing;
      mountedListParent = listParent;
      mountedOuterSidebar = outerSidebar || listParent;
      mountedContentPane = contentPane;
      mountedReferenceItem = referenceItem || null;
      mountedLang = getLanguage();
      syncPluginNavItems();
      return true;
    }

    const lang = getLanguage();
    try {
      if (referenceItem && win && typeof win.getComputedStyle === 'function') {
        navInactiveColor = String(win.getComputedStyle(referenceItem).color || '');
      }
    } catch (_e) {
      navInactiveColor = '';
    }
    const btn = buildNavItem(referenceItem, lang);
    const insertRef = findInsertReferenceAfterSettingsGroup(listParent, lastMatchedItem);
    if (insertRef && (domPrims.hasNativeDom || typeof listParent.insertBefore === 'function')) {
      safeInsertBefore(listParent, btn, insertRef);
    } else {
      safeAppendChild(listParent, btn);
    }

    mountedListParent = listParent;
    mountedOuterSidebar = outerSidebar || listParent;
    mountedContentPane = contentPane;
    mountedReferenceItem = referenceItem || null;
    mountedLang = lang;
    navElement = btn;
    syncPluginNavItems();

    // Close our panels smoothly whenever the user selects any other tab/item in the sidebar (native OR peer addon)
    const clickHost = mountedOuterSidebar || listParent;
    clickHostElement = clickHost;
    listClickHandler = (ev) => {
      const target = ev && ev.target;
      if (!target || !navElement || (!isOpen && !activePluginPageKey)) return;
      if (target === navElement || (navElement.contains && navElement.contains(target))) {
        return;
      }
      for (let i = 0; i < pluginNavElements.length; i += 1) {
        const pNav = pluginNavElements[i];
        if (pNav && (target === pNav || (pNav.contains && pNav.contains(target)))) {
          return;
        }
      }
      if (clickHost && clickHost.contains && clickHost.contains(target)) {
        closePanel({ restoreNative: false });
        closePluginPane({ restoreNative: true });
        if (!isOpen && !activePluginPageKey) {
          restoreNativeActiveSiblings();
          lastActiveTheme = null;
          restoreNativeContentChildren();
        }
      }
    };
    safeAddEventListener(clickHost, 'click', listClickHandler, true);
    return true;
  }

  function subtreeHasAnchorCandidate(node) {
    if (!node || node.nodeType !== 1) return false;
    if (
      typeof node.getAttribute === 'function' &&
      (safeGetAttribute(node, NAV_ATTR) === 'true' || safeGetAttribute(node, 'data-addon-host-ignore') === 'true')
    ) {
      return false;
    }
    if (node.children && node.children.length <= 2 && (node.firstChild || node.textContent)) {
      if (matchAnchorGroupIndex(node.textContent) !== -1) return true;
    }
    if (typeof node.querySelectorAll === 'function') {
      const desc = node.querySelectorAll(NAV_CANDIDATE_SEL);
      for (let i = 0; i < desc.length; i += 1) {
        const d = desc[i];
        if (!d || (d.children && d.children.length > 2) || (!d.firstChild && !d.textContent)) continue;
        if (matchAnchorGroupIndex(d.textContent) !== -1) return true;
      }
    }
    return false;
  }

  function mutationsMayAffectSettingsMount(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return true;
    if (navElement) {
      if (!navElement.isConnected || !mountedListParent || !mountedListParent.isConnected) {
        return true;
      }
      return getLanguage() !== mountedLang;
    }
    for (let i = 0; i < mutations.length; i += 1) {
      const m = mutations[i];
      if (!m) return true;
      if (m.target && m.target.nodeType === 1 && m.target.children && m.target.children.length <= 2) {
        if (matchAnchorGroupIndex(m.target.textContent) !== -1) return true;
      }
      const added = m.addedNodes;
      if (added && added.length > 0) {
        for (let j = 0; j < added.length; j += 1) {
          if (subtreeHasAnchorCandidate(added[j])) return true;
        }
      }
    }
    return false;
  }

  function scheduleEnsureMount() {
    if (disposed || mountTimer) return;
    mountTimer = setTimeout(() => {
      mountTimer = null;
      if (!disposed) ensureMount();
    }, 30);
  }

  function start() {
    if (disposed || started) return false;
    started = true;
    if (settingsPageCoordinator && typeof settingsPageCoordinator.setInlineHost === 'function') {
      unsubInlineHost = settingsPageCoordinator.setInlineHost({
        canMountInline,
        mountInlinePage,
      });
    }
    if (settingsPageCoordinator && typeof settingsPageCoordinator.onChange === 'function') {
      unsubSettingsPages = settingsPageCoordinator.onChange(() => {
        if (disposed) return;
        syncPluginNavItems();
        if (isOpen) renderPanel();
      });
    }
    if (themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      unsubLocale = themeAndI18n.onLocaleDidChange((nextLoc) => {
        if (disposed) return;
        const norm = normalizeLang(nextLoc) || getLanguage();
        userLangOverride = norm;
        mountedLang = norm;
        if (navElement && navElement.isConnected) {
          replaceLeafText(navElement, getNavLabel(norm), doc, safeCreateElement, safeAppendChild);
        }
        syncPluginNavItems();
        if (isOpen) renderPanel();
      });
    }
    ensureMount();
    const MO =
      domPrims.MutationObserverCtor ||
      (win && win.MutationObserver) ||
      (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
    const observeTarget = doc && (doc.documentElement || doc.body);
    if (MO && observeTarget) {
      observer = new MO((mutations) => {
        if (disposed || mountTimer || !mutationsMayAffectSettingsMount(mutations)) return;
        scheduleEnsureMount();
      });
      observer.observe(observeTarget, {
        childList: true,
        subtree: true,
      });
    }
    if (doc && doc.readyState === 'loading') {
      domReadyHandler = () => {
        domReadyHandler = null;
        if (!disposed) ensureMount();
      };
      safeAddEventListener(doc, 'DOMContentLoaded', domReadyHandler, { once: true });
    }
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (mountTimer) {
      clearTimeout(mountTimer);
      mountTimer = null;
    }
    if (flashTimer) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    if (domReadyHandler && doc) {
      try {
        safeRemoveEventListener(doc, 'DOMContentLoaded', domReadyHandler);
      } catch (_err) {}
      domReadyHandler = null;
    }
    if (observer) {
      try {
        observer.disconnect();
      } catch (_err) {}
      observer = null;
    }
    if (unsubInlineHost) {
      try {
        unsubInlineHost();
      } catch (_err) {}
      unsubInlineHost = null;
    }
    if (unsubSettingsPages) {
      try {
        unsubSettingsPages();
      } catch (_err) {}
      unsubSettingsPages = null;
    }
    if (unsubLocale) {
      try {
        unsubLocale();
      } catch (_err) {}
      unsubLocale = null;
    }
    closePluginPane({ restoreNative: false });
    closePanel({ restoreNative: true });
    restoreNativeActiveSiblings();
    lastActiveTheme = null;
    detachNavListeners();
    removePluginNavItems();
    if (navElement && navElement.parentNode) {
      try {
        safeRemoveChild(navElement.parentNode, navElement);
      } catch (_err) {}
    }
    if (paneHostElement && paneHostElement.parentNode) {
      try {
        safeRemoveChild(paneHostElement.parentNode, paneHostElement);
      } catch (_err) {}
    }
    if (pluginPaneHostElement && pluginPaneHostElement.parentNode) {
      try {
        safeRemoveChild(pluginPaneHostElement.parentNode, pluginPaneHostElement);
      } catch (_err) {}
    }
    navElement = null;
    navInactiveColor = '';
    paneHostElement = null;
    shadowRoot = null;
    pluginPaneHostElement = null;
    pluginShadowRoot = null;
    mountedListParent = null;
    mountedOuterSidebar = null;
    mountedContentPane = null;
    mountedReferenceItem = null;
    mountedLang = null;
  }

  function openHostBridgeSection() {
    if (disposed) return false;
    const opened = openPanel();
    if (!opened || !shadowRoot) return false;
    try {
      const bridgeEl =
        typeof shadowRoot.querySelector === 'function' ? shadowRoot.querySelector('.ah-bridge-card') : null;
      if (bridgeEl && typeof bridgeEl.scrollIntoView === 'function') {
        bridgeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch (_e) {}
    return true;
  }

  return Object.freeze({
    start,
    ensureMount,
    openPanel,
    openHostBridgeSection,
    closePanel,
    closePluginPane,
    refresh,
    dispose,
    getLanguage,
    setLanguage,
    isMounted: () => Boolean(navElement && navElement.isConnected),
    isOpen: () => isOpen,
    getActivePluginPageKey: () => activePluginPageKey,
    getElements: () => ({
      navElement,
      pluginNavElements: pluginNavElements.slice(),
      paneHostElement,
      shadowRoot,
      pluginPaneHostElement,
      pluginShadowRoot,
    }),
  });
}

module.exports = {
  NAV_ATTR,
  PLUGIN_NAV_ATTR,
  PANE_ATTR,
  PLUGIN_PANE_ATTR,
  LANG_STORAGE_KEY,
  DEFAULT_SETTINGS_UI_CONFIG,
  createHostSettingsUi,
};
