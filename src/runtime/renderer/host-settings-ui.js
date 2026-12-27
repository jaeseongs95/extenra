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

const {
  SCHEMA_UI_CSS,
  createSchemaUiController,
  createHeaderLocaleSwitch,
  readElementViewportBox,
  readLocaleSwitchSnapshot,
  resolveOverlayTargetElement,
  buildOverlayNodeSnapshot,
  collectOverlayNodeIds,
  findFocusedOverlayNodeId,
} = require('./ui-schema-renderer');
const { HOST_LOCALE_STORAGE_KEY, normalizeHostLocale } = require('./theme-i18n');
const { makeResolvedPromise, invokePromiseSafe } = require('./promise-safe');
const { isInsideSelectorList } = require('./ignore-guard');
const {
  TRUST_LEVELS,
  THEME_MODES,
  CAPABILITIES,
  RENDERER_ENTRY_MODES,
  ADDON_DISABLE_REASONS,
  CORE_ERROR_CODES,
  DESKTOP_ADDON_STATUSES,
  SHADOW_MODES,
  SETTINGS_PAGE_KINDS,
  UPDATE_TARGETS,
} = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const {
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectKeys,
  _ObjectHasOwn,
  _ReflectApply,
  _ArrayIsArray,
  _ArrayIncludes,
  _ArrayIndexOf,
  _ArrayFilter,
  _ArrayMap,
  _ArraySlice,
  _Map,
  _MapGet,
  _MapSet,
  _MapHas,
  _MapClear,
  _MapForEach,
  _MapSize,
  _Set,
  _SetAdd,
  _SetHas,
  _SetDelete,
  _SetClear,
  _SetForEach,
  _SetSize,
  _WeakMap,
  _WeakMapGet,
  _WeakMapSet,
  _WeakMapHas,
  _WeakMapDelete,
  _Error,
  _String,
  _StringTrim,
  _StringToLowerCase,
  _StringToUpperCase,
  _StringIncludes,
  _StringReplace,
  _StringSlice,
  _RegExpExec,
  _NumberIsFinite,
  _NumberIsInteger,
  _NumberParseInt,
  _MathMax,
  _MathMin,
  _MathAbs,
  _DateNow,
  defineSafeDataProp,
  pushSafeOwn,
  getOwn,
  setNestedMap,
  hasNestedMap,
  freezeNullDict,
  regexTestSafe,
  captureSafeTimers,
  captureDomPrimordials,
  MODULE_DOM_PRIMORDIALS,
  isTrustedUiEvent,
  readEventPropSafe,
  safePreventDefault,
  safeStopPropagation,
  safeEventTarget,
  ONCE_LISTENER_OPTIONS,
  reportSafeWarn,
  _Boolean,
  _Number,
} = require('./primordials');

const INLINE_SURFACE_MODES = freezeNullDict({
  INLINE_SETTINGS: 'inline-settings',
});

// Capture DOM/Event/JS primordials at kernel bundle load time (before any addon executes in World 998)
// using pre-uncurried bound functions so mutating Function.prototype.call, Symbol.hasInstance,
// EventTarget.prototype.addEventListener, Element.prototype.attachShadow, Node.prototype.appendChild,
// Element.prototype.setAttribute, Document.prototype.createElement, or Event.prototype.isTrusted
// cannot intercept or forge Admin UI actions.
const _WS_COLLAPSE_RE = /\s+/g;
const _DASH_ALPHA_RE = /-([a-z])/g;
const _HEADING_TAG_RE = /^H[1-6]$/;
const _SAFE_ERR_CODE_RE = /^ERR_[A-Z0-9_]+$/;
const _RGB_COLOR_PARSE_RE =
  /^rgba?\(\s*([0-9.]+)(?:\s*,\s*|\s+)([0-9.]+)(?:\s*,\s*|\s+)([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i;
const _HEX_COLOR_PARSE_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const NON_TAB_TAGS = freezeNullDict({
  H1: true, H2: true, H3: true, H4: true, H5: true, H6: true,
  HR: true, HEADER: true, FOOTER: true, P: true, LABEL: true,
});
const _ClipboardWriteTextNative =
  typeof Clipboard === 'function' && Clipboard.prototype && typeof Clipboard.prototype.writeText === 'function'
    ? Clipboard.prototype.writeText
    : null;

function readOwnErrorMessage(err) {
  if (!err || typeof err !== 'object') return '';
  try {
    const ownMsg = getOwn(err, 'message');
    if (typeof ownMsg === 'string') return ownMsg;
  } catch {
    return '';
  }
  return '';
}

function makeNullProtoObj(entries) {
  const out = _ObjectCreate(null);
  if (entries && typeof entries === 'object') {
    const keys = _ObjectKeys(entries);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (_ObjectHasOwn(entries, k)) {
        defineSafeDataProp(out, k, entries[k]);
      }
    }
  }
  return out;
}

function toNullProtoDeep(val, depth = 0) {
  if (val === null || typeof val !== 'object' || depth > 24) return val;
  if (_ArrayIsArray(val)) {
    const arr = [];
    for (let i = 0; i < val.length; i += 1) {
      if (_ObjectHasOwn(val, i)) {
        pushSafeOwn(arr, toNullProtoDeep(val[i], depth + 1));
      }
    }
    return arr;
  }
  const out = _ObjectCreate(null);
  const keys = _ObjectKeys(val);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (_ObjectHasOwn(val, k)) {
      defineSafeDataProp(out, k, toNullProtoDeep(val[k], depth + 1));
    }
  }
  return out;
}

function snapshotChildren(list) {
  const out = [];
  if (!list || typeof list.length !== 'number') return out;
  for (let i = 0; i < list.length; i += 1) {
    if (_ObjectHasOwn(list, i)) pushSafeOwn(out, list[i]);
  }
  return out;
}

const NAV_ATTR = 'data-addon-host-admin-nav';
const PLUGIN_NAV_ATTR = 'data-addon-host-plugin-settings-nav';
const PANE_ATTR = 'data-addon-host-admin-pane';
const PLUGIN_PANE_ATTR = 'data-addon-host-plugin-settings-pane';
const IGNORE_ATTR = 'data-addon-host-ignore';
const NO_TRANSLATE_ATTR = 'data-addon-host-no-translate';
const LANG_STORAGE_KEY = HOST_LOCALE_STORAGE_KEY;

const DEFAULT_SETTINGS_UI_CONFIG = freezeNullDict({
  navId: 'addon-manager',
  navLabel: freezeNullDict({
    en: 'Addon Manager',
    ko: '애드온 관리',
  }),
  anchorGroups: _ObjectFreeze([
    _ObjectFreeze(['general', '일반']),
    _ObjectFreeze(['application', '애플리케이션', '앱']),
    _ObjectFreeze(['appearance', '모양 및 테마', '외관', '모양', '화면']),
    _ObjectFreeze(['shortcuts', '단축키', '바로가기']),
    _ObjectFreeze(['notifications', '알림']),
    _ObjectFreeze(['models', '모델']),
    _ObjectFreeze(['browser', '브라우저']),
    _ObjectFreeze(['editor', '에디터']),
    _ObjectFreeze(['account', '계정']),
  ]),
});

const COPY_PAIRS = freezeNullDict({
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
    'Register an AddonManifest.v4 plugin with the host CLI to manage it here.',
    '호스트 CLI로 AddonManifest.v4 플러그인을 등록하면 이 화면에서 관리할 수 있습니다.',
  ],
  openSettings: ['Settings', '설정'],
  sectionPluginPages: ['Plugin Settings Pages', '플러그인 설정 페이지'],
  statusActive: ['Running', '실행 중'],
  statusDisabled: ['Disabled', '비활성'],
  statusDisabledConfig: ['Disabled (config.json)', '비활성 (config.json)'],
  statusDisabledConfigHint: [
    'Disabled in config.json (enabled: false). Re-enable the plugin in host settings to run it.',
    'config.json에서 비활성화됨(enabled: false) — 호스트 플러그인 설정에서 다시 켜면 실행됩니다.',
  ],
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
  remoteReasonDisabled: ['Disabled in config.json', 'config.json에서 비활성화됨'],
  remoteReasonDisabledConfig: ['Disabled in config.json', 'config.json에서 비활성화됨'],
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
  rebuildUnavailableCliMissing: [
    'In-app rebuild is disabled because the Extenra CLI path recorded in host-cli.json was not found (folder moved or removed). Run node ./bin/addon-host.js --upgrade once from your current Extenra folder, then refresh.',
    '인앱 재빌드가 비활성화되었습니다: host-cli.json에 기록된 Extenra CLI 경로를 찾을 수 없습니다(폴더 이동·삭제). 현재 Extenra 폴더에서 node ./bin/addon-host.js --upgrade 를 1회 실행한 뒤 새로고침하면 다시 활성화됩니다.',
  ],
  rebuildUnavailableGeneric: [
    'In-app rebuild is disabled because the local Extenra CLI was not found. Run node ./bin/addon-host.js --upgrade from your Extenra folder or install addon-host / extenra on PATH, then refresh.',
    '인앱 재빌드가 비활성화되었습니다: 로컬 Extenra CLI를 찾을 수 없습니다. Extenra 폴더에서 node ./bin/addon-host.js --upgrade 를 실행하거나 addon-host / extenra CLI를 PATH에 설치한 뒤 새로고침하세요.',
  ],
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
  bridgePortInvalid: ['Port must be an integer between 1024 and 65535.', '포트는 1024~65535 사이의 정수여야 합니다.'],
  bridgePairingLabel: [
    '1-Line Pairing Code (paste in Remote Web -> Addons -> Host Bridge)',
    '페어링 코드 (원격 웹 Addons → Host Bridge 탭에 붙여넣기)',
  ],
  bridgeCopyPairing: ['Copy Pairing Code', '페어링 코드 복사'],
  bridgeCopyBundleUrl: ['Copy Auto-Update Install URL', '모바일 자동 업데이트 URL 복사'],
  bridgeBundleHint: [
    'Open the auto-update URL once in your mobile browser (Violentmonkey/Tampermonkey) so updates install automatically whenever this PC rebuilds the bundle.',
    '모바일 브라우저(Violentmonkey 등) 주소창에 자동 업데이트 URL을 1회 열어 설치하면 PC 번들이 갱신될 때 자동으로 업데이트됩니다.',
  ],
  bridgeRotateToken: ['Rotate Token', '토큰 재발급'],
  bridgeTokenRotated: [
    'Rotated Remote Host Bridge token. Re-pair Remote Web.',
    '원격 호스트 브리지 토큰을 재발급했습니다. 원격 웹을 다시 페어링하세요.',
  ],
  copyServeCommand: ['Copy same-Wi-Fi QR command', '같은 Wi-Fi QR 복사 명령'],
  copyExtensionPath: ['Copy extension path', '확장 경로 복사'],
  copyUserscriptPath: ['Copy userscript path', 'Userscript 경로 복사'],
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
  trustConfirmMainHookShaLabel: ['Main Hook Bundle SHA-256', '메인 훅 번들 SHA-256'],
  trustConfirmMainHookWarning: [
    'This addon includes a Main Process Node.js hook (`mainHookScript`). Verify both digests carefully before confirming.',
    '이 애드온에는 메인 프로세스 Node.js 훅(`mainHookScript`)이 포함되어 있습니다. 두 무결성 해시를 모두 확인한 뒤 승인하세요.',
  ],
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
  errTrustMainHookShaChanged: [
    'Main Hook bundle digest changed on disk before confirmation — refreshed latest digest.',
    '승인 확인 중 메인 훅 번들이 변경되어 최신 해시로 다시 불러왔습니다.',
  ],
  errPluginAlreadyInstalled: [
    'Plugin is already installed. Use Update plugin instead of new repository install.',
    '이미 설치된 플러그인입니다. 신규 설치 대신 해당 애드온의 업데이트 버튼을 사용하세요.',
  ],
  errPluginSourceConflict: [
    'Blocked: repository conflicts with the source already bound to this pluginId.',
    '차단됨: 기존 플러그인에 바인딩된 GitHub 저장소와 일치하지 않습니다.',
  ],
  errPluginSyncLockBusy: [
    'Another installation or update for this plugin is currently in progress. Please try again shortly.',
    '이 플러그인에 대한 다른 설치 또는 업데이트 작업이 진행 중입니다. 잠시 후 다시 시도하세요.',
  ],
  errUpdatePermissionExpansion: [
    'Blocked automatic update: manifest requests expanded permissions that require manual host installation review.',
    '자동 업데이트 차단됨: 새 버전이 추가 권한을 요청하여 호스트의 수동 검토가 필요합니다.',
  ],
  errUntrustedSource: [
    'Blocked: repository is not in your Trusted Asset Sources allowlist.',
    '차단됨: 신뢰 가능한 자산 소스 허용 목록에 없는 GitHub 저장소입니다.',
  ],
  errUntrustedHostSource: [
    'Blocked: host update source does not match trusted Extenra source.',
    '차단됨: Extenra 호스트 신뢰 소스와 일치하지 않습니다.',
  ],
  errUntrustedNoRelease: [
    'Blocked: repository has no immutable published GitHub Release.',
    '차단됨: 게시된 정식 GitHub Release가 없어 설치·업데이트할 수 없습니다.',
  ],
  errUntrustedDraft: [
    'Blocked: draft GitHub Releases cannot be installed or updated.',
    '차단됨: Draft(임시) GitHub Release는 사용할 수 없습니다.',
  ],
  errUntrustedPrerelease: [
    'Blocked: prerelease updates are disabled in Trusted Asset Sources policy.',
    '차단됨: 신뢰 소스 정책에서 사전 릴리즈(Prerelease)가 비활성화되어 있습니다.',
  ],
  errAssetDigestMismatch: [
    'Blocked: downloaded asset SHA-256 digest does not match GitHub release digest.',
    '차단됨: 다운로드한 자산의 SHA-256 해시가 릴리즈 다이제스트와 일치하지 않습니다.',
  ],
  errAssetChecksumMismatch: [
    'Blocked: downloaded asset checksum does not match SHA256SUMS.',
    '차단됨: 다운로드한 자산이 SHA256SUMS.txt 체크섬과 일치하지 않습니다.',
  ],
  errAssetChecksumMissing: [
    'Blocked: required release checksum entry is missing.',
    '차단됨: 필수 체크섬(SHA256SUMS.txt) 항목이 누락되었습니다.',
  ],
  errAssetSigMissing: [
    'Blocked: required Ed25519 release signature (.sig) is missing.',
    '차단됨: 필수 Ed25519 릴리즈 서명(.sig) 파일이 없습니다.',
  ],
  errAssetSigInvalid: [
    'Blocked: Ed25519 release signature verification failed.',
    '차단됨: Ed25519 릴리즈 서명 검증에 실패했습니다.',
  ],
  errPublicKeyMissing: [
    'Blocked: Ed25519 public key is missing for signed release verification.',
    '차단됨: 서명 검증에 필요한 Ed25519 공개 키가 설정되지 않았습니다.',
  ],
  errInvalidPublicKey: [
    'Invalid Ed25519 public key PEM format.',
    '올바른 Ed25519 공개 키(PEM) 형식이 아닙니다.',
  ],
  errManifestIntegrity: [
    'Blocked: plugin bundle SHA-256 does not match manifest integrity pin.',
    '차단됨: 플러그인 번들 SHA-256이 매니페스트 무결성 해시와 일치하지 않습니다.',
  ],
  errRuntimeIntegrity: [
    'Blocked: staged Extenra runtime bundle failed integrity verification.',
    '차단됨: Extenra 런타임 번들 무결성 검증에 실패했습니다.',
  ],
  errUpdateDowngrade: [
    'Update skipped: target version is not newer than currently installed version.',
    '업데이트 차단됨: 현재 설치된 버전보다 높지 않은 버전(동일 또는 다운그레이드)입니다.',
  ],
  errUpdatePluginIdMismatch: [
    'Blocked: release manifest pluginId does not match target plugin.',
    '차단됨: 릴리즈 매니페스트의 pluginId가 대상 플러그인과 일치하지 않습니다.',
  ],
  errUpdateSourceUnbound: [
    'No trusted GitHub repository is linked to this plugin yet.',
    '이 플러그인에 연결된 신뢰 GitHub 저장소가 아직 없습니다.',
  ],
  errInvalidGithubOwner: ['Invalid GitHub owner or organization name.', '올바른 GitHub 소유자/조직 이름이 아닙니다.'],
  updateCardTitle: ['Extenra Framework Updates', 'Extenra 프레임워크 자동 업데이트'],
  checkUpdatesBtn: ['Check for Updates', '업데이트 확인'],
  checkingUpdatesBtn: ['Checking...', '확인 중...'],
  updateHostBtn: ['Update Extenra', 'Extenra 업데이트'],
  updatingHostBtn: ['Updating Extenra...', '업데이트 적용 중...'],
  autoUpdateToggle: ['Automatic background check', '백그라운드 자동 확인'],
  hostUpToDateLabel: ['Up to date', '최신 버전'],
  hostUpdateAvailLabel: ['Update available', '업데이트 가능'],
  hostRestartBannerPrefix: [
    'Restart the host app once to activate staged Extenra',
    'Extenra 새 버전 적용 준비 완료 — 호스트 앱을 1회 재시작하면 활성화됩니다:',
  ],
  lastCheckedPrefix: ['Last checked', '마지막 확인'],
  neverChecked: ['Never checked', '미확인'],
  updatesCheckedFlash: ['Checked trusted Extenra & plugin updates.', '신뢰 소스를 기준으로 Extenra 및 플러그인 업데이트를 확인했습니다.'],
  updatesCheckError: ['Failed to check for updates.', '업데이트 확인에 실패했습니다.'],
  hostUpdateSuccess: ['Staged Extenra update. Restart the host app to apply.', 'Extenra 업데이트를 안전하게 스테이징했습니다. 호스트 앱 재시작 후 적용됩니다.'],
  hostUpdateError: ['Failed to update Extenra.', 'Extenra 자체 업데이트에 실패했습니다.'],
  trustedSourcesToggle: ['Trusted Asset Sources', '신뢰 가능한 자산 소스 관리'],
  trustedSourcesDesc: [
    'New installs and updates only accept immutable GitHub Releases from allowlisted owners/repos with SHA-256 (and optional Ed25519) verification.',
    '신규 설치와 업데이트 모두 아래 허용 목록의 GitHub 정식 릴리즈 + SHA-256(선택적 Ed25519 서명) 검증을 통과한 자산만 허용합니다.',
  ],
  trustedOwnersLabel: ['Trusted GitHub Owners', '신뢰 GitHub 소유자'],
  trustedReposLabel: ['Pinned Repositories', '핀 고정 저장소 (Ed25519 서명 지원)'],
  addOwnerPlaceholder: ['GitHub owner (e.g. jaeseongs95)', 'GitHub 소유자 (예: jaeseongs95)'],
  addOwnerBtn: ['Add Owner', '소유자 추가'],
  addRepoPlaceholder: ['owner/repo', 'owner/repo'],
  addRepoPemPlaceholder: ['Optional Ed25519 public key PEM', '선택: Ed25519 공개 키 (PEM)'],
  addRepoBtn: ['Add Repo', '저장소 추가'],
  removeSourceBtn: ['Remove', '제거'],
  trustedSourcesSaved: ['Updated Trusted Asset Sources policy.', '신뢰 가능한 자산 소스 정책을 저장했습니다.'],
  trustedSourcesError: ['Failed to update Trusted Asset Sources policy.', '신뢰 소스 정책 업데이트에 실패했습니다.'],
  updateAddonBtn: ['Update', '업데이트'],
  updatingAddonBtn: ['Updating...', '업데이트 중...'],
  bindSourceBtn: ['Link GitHub', '소스 연결'],
  bindSourceSaveBtn: ['Bind Source', '연결 저장'],
  bindSourcePlaceholder: ['owner/repo or https://github.com/owner/repo', 'owner/repo 또는 GitHub 주소'],
  boundSourcePrefix: ['Source', '소스'],
  pluginUpdateSuccess: ['Updated and activated plugin.', '플러그인을 신뢰 검증 후 최신 버전으로 업데이트했습니다.'],
  pluginUpdateNeedsTrust: [
    'Updated plugin files. Review new SHA-256 below and click Confirm & Activate.',
    '플러그인 파일을 업데이트했습니다. 아래 새 SHA-256을 확인한 뒤 승인 확정을 눌러 실행하세요.',
  ],
  pluginUpdateError: ['Failed to update plugin.', '플러그인 업데이트에 실패했습니다.'],
  sourceBoundSuccess: ['Linked trusted update source for plugin.', '플러그인의 신뢰 업데이트 소스를 연결했습니다.'],
  sourceBindError: ['Failed to link update source.', '업데이트 소스 연결에 실패했습니다.'],
});

function buildLocaleCopy(index) {
  const out = _ObjectCreate(null);
  const keys = _ObjectKeys(COPY_PAIRS);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    out[k] = COPY_PAIRS[k][index];
  }
  return _ObjectFreeze(out);
}

const COPY = freezeNullDict({
  en: buildLocaleCopy(0),
  ko: buildLocaleCopy(1),
});

const PANEL_CSS = `
:host {
  color-scheme: dark;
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
  --input-border: #64748b;
  --text-primary: #f1f5f9;
  --text-secondary: #cbd5e1;
  --text-muted: #94a3b8;
  --accent: #38bdf8;
  --accent-strong: #0369a1;
  --btn-primary-bg: rgba(56, 189, 248, 0.16);
  --btn-primary-border: #38bdf8;
  --btn-primary-fg: #7dd3fc;
  --btn-primary-hover-bg: rgba(56, 189, 248, 0.24);
  --btn-primary-hover-border: var(--accent);
  --code-bg: rgba(0, 0, 0, 0.28);
  --code-fg: #e2e8f0;
  --panel-inset-bg: rgba(15, 23, 42, 0.42);
  --ok-bg: rgba(34, 197, 94, 0.14);
  --ok-fg: #4ade80;
  --ok-border: rgba(34, 197, 94, 0.3);
  --warn-bg: rgba(245, 158, 11, 0.14);
  --warn-fg: #fbbf24;
  --warn-border: #f59e0b;
  --err-bg: rgba(239, 68, 68, 0.14);
  --err-fg: #fca5a5;
  --err-border: #f87171;
  --btn-warn-hover-bg: rgba(245, 158, 11, 0.22);
  --btn-danger-hover-bg: rgba(239, 68, 68, 0.22);
  --btn-danger-solid-bg: #b91c1c;
  --btn-danger-solid-hover-bg: #991b1b;
  --btn-danger-solid-border: #ef4444;
  --btn-danger-solid-fg: #ffffff;
  --chip-bg: rgba(148, 163, 184, 0.12);
  --chip-fg: #cbd5e1;
  --switch-off: #64748b;
  --switch-on: #15803d;
  --focus-ring: #38bdf8;
}

:host([data-theme="light"]) {
  color-scheme: light;
  color: #0f172a;
  --card-bg: rgba(15, 23, 42, 0.03);
  --card-bg-hover: rgba(15, 23, 42, 0.055);
  --card-border: rgba(15, 23, 42, 0.12);
  --input-border: #64748b;
  --text-primary: #0f172a;
  --text-secondary: #334155;
  --text-muted: #475569;
  --accent: #0369a1;
  --accent-strong: #0369a1;
  --btn-primary-bg: rgba(3, 105, 161, 0.1);
  --btn-primary-border: #0369a1;
  --btn-primary-fg: #075985;
  --btn-primary-hover-bg: rgba(3, 105, 161, 0.18);
  --btn-primary-hover-border: var(--accent);
  --code-bg: rgba(15, 23, 42, 0.06);
  --code-fg: #0f172a;
  --panel-inset-bg: rgba(15, 23, 42, 0.04);
  --ok-bg: rgba(21, 128, 61, 0.1);
  --ok-fg: #166534;
  --ok-border: rgba(21, 128, 61, 0.28);
  --warn-bg: rgba(180, 83, 9, 0.1);
  --warn-fg: #92400e;
  --warn-border: #b45309;
  --err-bg: rgba(220, 38, 38, 0.1);
  --err-fg: #991b1b;
  --err-border: #dc2626;
  --btn-warn-hover-bg: rgba(180, 83, 9, 0.16);
  --btn-danger-hover-bg: rgba(220, 38, 38, 0.14);
  --btn-danger-solid-bg: #b91c1c;
  --btn-danger-solid-hover-bg: #991b1b;
  --btn-danger-solid-border: #991b1b;
  --btn-danger-solid-fg: #ffffff;
  --chip-bg: rgba(15, 23, 42, 0.07);
  --chip-fg: #334155;
  --switch-off: #64748b;
  --switch-on: #166534;
  --focus-ring: #0369a1;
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
  min-width: 0;
  color: var(--text-primary);
  overflow-y: auto;
  overflow-x: hidden;
  height: 100%;
  word-break: keep-all;
  overflow-wrap: anywhere;
  scrollbar-width: thin;
  scrollbar-color: rgba(148, 163, 184, 0.28) transparent;
}
@media (max-width: 480px) {
  .ah-root {
    padding: 12px 10px 20px;
    gap: 12px;
  }
  .ah-header {
    padding-right: 0;
  }
  .ah-addon-card,
  .ah-sync-card,
  .ah-update-card,
  .ah-install-card {
    padding: 10px 12px;
  }
  .ah-addon-control {
    align-items: flex-start;
    width: 100%;
  }
  .ah-addon-actions {
    justify-content: flex-start;
  }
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
  min-width: 24px;
  min-height: 24px;
  padding: 4px 8px;
  cursor: pointer;
  line-height: 1.2;
  white-space: nowrap;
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
  border: 1px solid var(--input-border);
  background: var(--card-bg);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
}

.ah-btn:hover:not(:disabled) {
  background: var(--card-bg-hover);
  border-color: var(--text-muted);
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
  background: var(--btn-primary-bg);
  border-color: var(--btn-primary-border);
  color: var(--btn-primary-fg);
}

.ah-btn-primary:hover:not(:disabled) {
  background: var(--btn-primary-hover-bg);
  border-color: var(--btn-primary-hover-border);
}

.ah-btn-warn {
  background: var(--warn-bg);
  border-color: var(--warn-border);
  color: var(--warn-fg);
}

.ah-btn-warn:hover:not(:disabled) {
  background: var(--btn-warn-hover-bg);
}

.ah-btn-danger {
  background: var(--err-bg);
  border-color: var(--err-border);
  color: var(--err-fg);
}

.ah-btn-danger:hover:not(:disabled) {
  background: var(--btn-danger-hover-bg);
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

.ah-trust-confirm--revoke .ah-btn-danger {
  background: var(--btn-danger-solid-bg);
  border-color: var(--btn-danger-solid-border);
  color: var(--btn-danger-solid-fg);
}

.ah-trust-confirm--revoke .ah-btn-danger:hover:not(:disabled) {
  background: var(--btn-danger-solid-hover-bg);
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
  font-variant-numeric: tabular-nums;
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
  font-variant-numeric: tabular-nums;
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
  width: 42px;
  height: 24px;
  min-width: 42px;
  min-height: 24px;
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
  transform: translateX(20px);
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
  background: var(--code-bg);
  border: 1px solid var(--card-border);
  color: var(--code-fg);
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
  border: 1px solid var(--input-border);
  background: var(--code-bg);
  color: var(--text-primary);
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.ah-input::placeholder {
  color: var(--text-muted);
  opacity: 1;
}

.ah-select option {
  background: #161b24;
  color: #f1f5f9;
}

:host([data-theme="light"]) .ah-select option {
  background: #ffffff;
  color: #0f172a;
}

.ah-input[aria-invalid="true"] {
  border-color: var(--err-border);
}

.ah-inline-field-err {
  font-size: 11.5px;
  color: var(--err-fg);
  margin: 0;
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
  background: var(--panel-inset-bg);
  border: 1px solid var(--card-border);
}

.ah-install-guide--warn {
  border-color: var(--warn-border);
  background: rgba(245, 158, 11, 0.12);
  color: var(--text-primary);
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

.ah-update-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
}

.ah-update-card--avail {
  border-color: var(--ok-border);
  background: rgba(16, 185, 129, 0.06);
}

.ah-update-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.ah-trusted-sources {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--card-border);
}

.ah-source-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ah-source-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: var(--chip-bg);
  color: var(--chip-fg);
  border: 1px solid var(--card-border);
}

.ah-field-error {
  font-size: 11.5px;
  color: var(--err-fg);
  line-height: 1.4;
}

.ah-source-chip-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  min-height: 24px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
}

.ah-source-chip-remove:hover {
  color: var(--err-fg);
}

.ah-source-chip-remove:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
  border-radius: 4px;
}

.ah-bind-strip {
  flex: 1 0 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--panel-inset-bg);
  border: 1px solid var(--card-border);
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
  line-height: 1.5;
  word-break: keep-all;
  overflow-wrap: break-word;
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
  overflow-y: auto;
}
`;

const INLINE_HEADER_HOST_CSS = `
:host {
  height: auto;
}
`;

function normalizeText(value) {
  return _StringToLowerCase(_StringTrim(_StringReplace(_String(value || ''), _WS_COLLAPSE_RE, ' ')));
}

function normalizeLang(value) {
  const norm = normalizeHostLocale(value);
  return norm === 'ko' || norm === 'en' ? norm : null;
}

function readStoredLanguage(win) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.getItem === 'function') {
      return normalizeLang(storage.getItem(LANG_STORAGE_KEY));
    }
  } catch (_err) {
    reportSafeWarn('host-settings-ui:readStoredLanguage', _err);
    return null;
  }
  return null;
}

function writeStoredLanguage(win, lang) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(LANG_STORAGE_KEY, lang);
      return true;
    }
  } catch (_err) {
    reportSafeWarn('host-settings-ui:writeStoredLanguage', _err);
    return false;
  }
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
        ? normalizeLang(_String(doc.documentElement.lang))
        : null;
    if (docLang) return docLang;
    const nav = win && win.navigator;
    let navLang = null;
    if (nav) {
      const fallbackNavLang = _ArrayIsArray(nav.languages) && _ObjectHasOwn(nav.languages, 0) ? nav.languages[0] : '';
      navLang = normalizeLang(nav.language || fallbackNavLang);
    }
    if (navLang) return navLang;
  } catch (err) {
    reportSafeWarn('host-settings-ui:resolveLanguage', err);
  }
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
  if (_ArrayIsArray(extraNoTranslateAttributes)) {
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      if (!_ObjectHasOwn(extraNoTranslateAttributes, i)) continue;
      const attr = extraNoTranslateAttributes[i];
      if (typeof attr === 'string' && attr) {
        try {
          setAttr(el, attr, 'true');
        } catch (err) {
          reportSafeWarn(`host-settings-ui:applyShieldAttr:${attr}`, err);
        }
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
    case CORE_ERROR_CODES.SLOT_CONFLICT:
      return t.errSlotConflict;
    case 'ERR_TRUST_SHA_CHANGED':
    case 'ERR_TRUST_RENDERER_SHA_REQUIRED':
      return t.errTrustShaChanged;
    case 'ERR_TRUST_MAIN_HOOK_SHA_CHANGED':
    case 'ERR_TRUST_MAIN_HOOK_SHA_REQUIRED':
      return t.errTrustMainHookShaChanged;
    case 'ERR_PLUGIN_ALREADY_INSTALLED':
      return t.errPluginAlreadyInstalled;
    case 'ERR_PLUGIN_SOURCE_CONFLICT':
      return t.errPluginSourceConflict;
    case 'ERR_PLUGIN_SYNC_LOCK_BUSY':
      return t.errPluginSyncLockBusy;
    case 'ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER':
      return t.errUpdatePermissionExpansion;
    case 'ERR_UNTRUSTED_ASSET_SOURCE':
      return t.errUntrustedSource;
    case 'ERR_UNTRUSTED_HOST_SOURCE':
      return t.errUntrustedHostSource;
    case 'ERR_UNTRUSTED_NO_RELEASE':
      return t.errUntrustedNoRelease;
    case 'ERR_UNTRUSTED_DRAFT_RELEASE':
      return t.errUntrustedDraft;
    case 'ERR_UNTRUSTED_PRERELEASE':
      return t.errUntrustedPrerelease;
    case 'ERR_ASSET_DIGEST_MISMATCH':
      return t.errAssetDigestMismatch;
    case 'ERR_ASSET_CHECKSUM_MISMATCH':
      return t.errAssetChecksumMismatch;
    case 'ERR_ASSET_CHECKSUM_MISSING':
      return t.errAssetChecksumMissing;
    case 'ERR_ASSET_SIGNATURE_MISSING':
      return t.errAssetSigMissing;
    case 'ERR_ASSET_SIGNATURE_INVALID':
      return t.errAssetSigInvalid;
    case 'ERR_TRUSTED_PUBLIC_KEY_MISSING':
      return t.errPublicKeyMissing;
    case 'ERR_INVALID_ED25519_PUBLIC_KEY':
      return t.errInvalidPublicKey;
    case 'ERR_MANIFEST_INTEGRITY_MISMATCH':
      return t.errManifestIntegrity;
    case 'ERR_RUNTIME_INTEGRITY_MISMATCH':
      return t.errRuntimeIntegrity;
    case 'ERR_UPDATE_DOWNGRADE_BLOCKED':
    case 'ERR_ALREADY_UP_TO_DATE':
      return t.errUpdateDowngrade;
    case 'ERR_UPDATE_PLUGIN_ID_MISMATCH':
      return t.errUpdatePluginIdMismatch;
    case 'ERR_UPDATE_SOURCE_UNBOUND':
      return t.errUpdateSourceUnbound;
    case 'ERR_INVALID_GITHUB_OWNER':
      return t.errInvalidGithubOwner;
    default:
      return typeof reason === 'string' && regexTestSafe(_SAFE_ERR_CODE_RE, reason) ? reason : null;
  }
}

function resolveRemoteReasonLabel(reason, t) {
  switch (reason) {
    case 'ERR_UNSUPPORTED_HOST_CAPABILITY':
      return t.remoteReasonDesktopOnly;
    case 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE':
      return t.remoteReasonConfigBridge;
    case ADDON_DISABLE_REASONS.DISABLED_IN_CONFIG:
    case ADDON_DISABLE_REASONS.SKIPPED_DISABLED:
      return t.remoteReasonDisabled;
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

function buildDesktopStatusBadge(addon, t, createBadgeFn, setAttrFn) {
  const desktopStatus = getOwn(addon, 'desktopStatus');
  const desktopReason = getOwn(addon, 'desktopReason');
  if (desktopStatus === DESKTOP_ADDON_STATUSES.ACTIVE) {
    return createBadgeFn(t.statusActive, 'ok', true);
  }
  if (desktopStatus === DESKTOP_ADDON_STATUSES.DISABLED) {
    const isConfigDisabled =
      !desktopReason ||
      desktopReason === ADDON_DISABLE_REASONS.SKIPPED_DISABLED ||
      desktopReason === ADDON_DISABLE_REASONS.DISABLED_IN_CONFIG;
    const badge = createBadgeFn(isConfigDisabled ? t.statusDisabledConfig : t.statusDisabled, 'neutral', true);
    if (isConfigDisabled) {
      setAttrFn(badge, 'title', t.statusDisabledConfigHint);
      setAttrFn(badge, 'data-ah-status-reason', desktopReason || ADDON_DISABLE_REASONS.DISABLED_IN_CONFIG);
    }
    return badge;
  }
  if (desktopStatus === DESKTOP_ADDON_STATUSES.REJECTED) {
    return createBadgeFn(t.statusRejected, 'err', true);
  }
  if (desktopStatus === DESKTOP_ADDON_STATUSES.FAILED) {
    return createBadgeFn(t.statusFailed, 'err', true);
  }
  return createBadgeFn(t.statusPending, 'warn', true);
}

function parseCssColor(rawColor) {
  if (typeof rawColor !== 'string' || !rawColor) return null;
  const s = _StringToLowerCase(_StringTrim(rawColor));
  if (!s || s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const m = _RegExpExec(_RGB_COLOR_PARSE_RE, s);
  if (m) {
    const r = _Number(m[1]);
    const g = _Number(m[2]);
    const b = _Number(m[3]);
    let a = 1;
    if (m[4] !== undefined) {
      const aStr = m[4];
      if (aStr.length > 0 && aStr[aStr.length - 1] === '%') {
        a = _Number(_StringSlice(aStr, 0, aStr.length - 1)) / 100;
      } else {
        a = _Number(aStr);
      }
    }
    if (!_NumberIsFinite(r) || !_NumberIsFinite(g) || !_NumberIsFinite(b) || !_NumberIsFinite(a)) return null;
    return {
      r: _MathMax(0, _MathMin(255, r)),
      g: _MathMax(0, _MathMin(255, g)),
      b: _MathMax(0, _MathMin(255, b)),
      a: _MathMax(0, _MathMin(1, a)),
    };
  }
  const hm = _RegExpExec(_HEX_COLOR_PARSE_RE, s);
  if (hm) {
    const hex = hm[1];
    if (hex.length === 3) {
      return {
        r: _NumberParseInt(hex[0] + hex[0], 16),
        g: _NumberParseInt(hex[1] + hex[1], 16),
        b: _NumberParseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    return {
      r: _NumberParseInt(_StringSlice(hex, 0, 2), 16),
      g: _NumberParseInt(_StringSlice(hex, 2, 4), 16),
      b: _NumberParseInt(_StringSlice(hex, 4, 6), 16),
      a: 1,
    };
  }
  return null;
}

function compositeColorOver(fg, bg) {
  const a = fg.a;
  const inv = 1 - a;
  return {
    r: fg.r * a + bg.r * inv,
    g: fg.g * a + bg.g * inv,
    b: fg.b * a + bg.b * inv,
    a: 1,
  };
}

function srgbToLinear(ch) {
  const s = ch / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb) {
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b);
}

function wcagContrastRatio(rgbA, rgbB) {
  const lA = relativeLuminance(rgbA);
  const lB = relativeLuminance(rgbB);
  const hi = lA > lB ? lA : lB;
  const lo = lA > lB ? lB : lA;
  return (hi + 0.05) / (lo + 0.05);
}

function hasValidThemeContrast(fgStr, bgStr, minRatio = 4.5) {
  const fg = parseCssColor(fgStr);
  const bg = parseCssColor(bgStr);
  if (!fg || !bg || fg.a <= 0 || bg.a <= 0) return false;
  const effFg = fg.a < 1 ? compositeColorOver(fg, bg) : fg;
  return wcagContrastRatio(effFg, bg) >= minRatio;
}

function isValidActiveNavColorPair(bgStr, fgStr, isLight) {
  const bg = parseCssColor(bgStr);
  const fg = parseCssColor(fgStr);
  if (!bg || !fg || bg.a <= 0.01 || fg.a <= 0.01) return false;
  const baseRgb = isLight ? { r: 255, g: 255, b: 255, a: 1 } : { r: 13, g: 17, b: 23, a: 1 };
  const effBg = compositeColorOver(bg, baseRgb);
  const bgLum = relativeLuminance(effBg);
  if (isLight ? bgLum < 0.5 : bgLum > 0.35) return false;
  const effFg = compositeColorOver(fg, effBg);
  return wcagContrastRatio(effFg, effBg) >= 4.5;
}

function isVisibleBgColor(rawBg) {
  const bg = _StringToLowerCase(_StringTrim(_String(rawBg || '')));
  return _Boolean(bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'rgba(0,0,0,0)');
}

function hasVisibleBackground(el, win) {
  if (!el || !win || typeof win.getComputedStyle !== 'function') return false;
  try {
    return isVisibleBgColor(win.getComputedStyle(el).backgroundColor);
  } catch (_err) {
    reportSafeWarn('host-settings-ui:hasVisibleBackground', _err);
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
        if (_StringTrim(_String(ch.nodeValue !== undefined ? ch.nodeValue : ch.textContent || '')).length > 0) {
          pushSafeOwn(textNodes, ch);
        }
      } else if (ch.nodeType === 1) {
        const tag = _StringToUpperCase(_String(ch.tagName || ''));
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
  const hasSvg = _Boolean(rootEl.querySelector && rootEl.querySelector('svg'));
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
    const camel = _StringReplace(prop, _DASH_ALPHA_RE, (_m, ch) => _StringToUpperCase(ch));
    el.style[camel] = value;
  }
}

function removeStyleProp(el, prop, restoreValue, restorePriority) {
  if (!el || !el.style) return;
  if (typeof el.style.setProperty === 'function' && restoreValue) {
    el.style.setProperty(prop, restoreValue, restorePriority || '');
    return;
  }
  if (typeof el.style.removeProperty === 'function') {
    el.style.removeProperty(prop);
  }
  const camel = _StringReplace(prop, _DASH_ALPHA_RE, (_m, ch) => _StringToUpperCase(ch));
  el.style[camel] = restoreValue || '';
}

/**
 * Creates the built-in Extenra Addon Manager settings modal/drawer UI controller.
 *
 * @param {Document} doc
 * @param {Window & typeof globalThis} win
 * @param {Record<string, unknown>} [opts={}]
 * @returns {Record<string, Function>}
 */
function createHostSettingsUi(doc, win, opts) {
  const domPrims = MODULE_DOM_PRIMORDIALS.hasNativeDom ? MODULE_DOM_PRIMORDIALS : captureDomPrimordials(win);
  const timers = captureSafeTimers(win);
  const capturedClipboard = win && win.navigator && win.navigator.clipboard ? win.navigator.clipboard : null;
  const capturedClipboardWriteText =
    capturedClipboard && typeof capturedClipboard.writeText === 'function'
      ? capturedClipboard.writeText
      : null;
  const hostBridge = getOwn(opts, 'hostBridge') || null;
  const settingsPageCoordinator = getOwn(opts, 'settingsPageCoordinator') || null;
  const themeAndI18n = getOwn(opts, 'themeAndI18n') || null;
  const overlayRegistry = getOwn(opts, 'overlayRegistry') || null;
  const rawSettingsUi = getOwn(opts, 'settingsUi');
  const settingsUiCfg = rawSettingsUi && typeof rawSettingsUi === 'object' ? rawSettingsUi : DEFAULT_SETTINGS_UI_CONFIG;
  const rawExtraNoTranslate = getOwn(opts, 'extraNoTranslateAttributes');
  const extraNoTranslateAttributes = _ArrayIsArray(rawExtraNoTranslate) ? rawExtraNoTranslate : [];
  const excludeSelectorSet = new _Set();
  const excludeLists = [getOwn(opts, 'excludeAncestorSelectors'), getOwn(settingsUiCfg, 'excludeAncestorSelectors')];
  for (let li = 0; li < excludeLists.length; li += 1) {
    const list = excludeLists[li];
    if (!_ArrayIsArray(list)) continue;
    for (let i = 0; i < list.length; i += 1) {
      if (_ObjectHasOwn(list, i) && typeof list[i] === 'string' && _StringTrim(list[i])) {
        _SetAdd(excludeSelectorSet, _StringTrim(list[i]));
      }
    }
  }
  const excludeSelectors = [];
  _SetForEach(excludeSelectorSet, (sel) => { pushSafeOwn(excludeSelectors, sel); });
  const isInsideExcludedAncestor = (node) =>
    isInsideSelectorList(node, excludeSelectors, { getAttr: safeGetAttribute });
  const rawAnchorGroups = getOwn(settingsUiCfg, 'anchorGroups');
  const anchorGroups =
    _ArrayIsArray(rawAnchorGroups) && rawAnchorGroups.length > 0
      ? rawAnchorGroups
      : DEFAULT_SETTINGS_UI_CONFIG.anchorGroups;

  let disposed = false;
  let started = false;
  let observer = null;
  let domReadyHandler = null;
  let mountTimer = null;
  let unsubTheme = null;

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
  let panelStyleEl = null;
  let panelRootEl = null;
  let pluginPaneHostElement = null;
  let pluginShadowRoot = null;
  let pluginStyleEl = null;
  let inlineHeaderStyleEl = null;
  let headerShadowRef = null;
  let canvasHostElement = null;
  let activeInlineOverlayId = null;
  let activeNativeTabLabel = null;
  let localInlineOverlaySeq = 0;
  let canvasStyleEl = null;
  let statusBannerSlot = null;
  let panelImeComposing = false;
  let pendingDeferredPanelRender = false;
  let pendingScrollToRemoteBridge = false;
  let activePluginPageKey = null;
  let activePluginOwnerId = null;
  let activePluginPageId = null;
  let activePluginCloseFn = null;
  let lastActiveTheme = null;
  let isOpen = false;
  let isLoading = false;
  let lastState = null;
  let lastError = null;
  let flashMessage = null;
  let flashTimer = null;
  let pendingToggleIds = new _Set();
  let pendingTrustIds = new _Set();
  let confirmTrustPluginId = null;
  let confirmRevokePluginId = null;
  let githubRepoInput = '';
  let githubInputClearPending = false;
  let githubInstallBusy = false;
  let updateCheckBusy = false;
  let hostUpdateBusy = false;
  let pendingPluginUpdateIds = new _Set();
  let trustedSourcesOpen = false;
  let trustedOwnerInput = '';
  let trustedRepoInput = '';
  let trustedRepoPemInput = '';
  let trustedSourcesBusy = false;
  let bindSourcePluginId = null;
  let bindSourceInput = '';
  let bindSourceBusy = false;
  let bridgeBusy = false;
  let rebuildBusy = false;
  let bridgeDraft = null;
  let bridgeDraftDirty = false;
  let bridgePortError = null;
  let stateSeq = 0;
  let refreshInFlightCount = 0;
  const savedChildDisplay = new _WeakMap();
  const suppressedSiblingStyles = new _Map(); // el -> { bg, bgPriority, color, colorPriority }
  let clickHostElement = null;
  let listClickHandler = null;
  let navClickTarget = null;
  let navClickHandler = null;
  const activeCopyFlashTimers = new _Set();
  const copyBtnOriginalText = new _WeakMap();
  const copyBtnTimers = new _WeakMap();

  function setLastState(nextState) {
    lastState = nextState && typeof nextState === 'object' ? toNullProtoDeep(nextState) : null;
  }

  function getNavLabel(lang) {
    const labels = getOwn(settingsUiCfg, 'navLabel');
    if (labels && typeof labels === 'object') {
      const koLabel = getOwn(labels, 'ko');
      const enLabel = getOwn(labels, 'en');
      if (lang === 'ko' && typeof koLabel === 'string' && _StringTrim(koLabel)) return _StringTrim(koLabel);
      if (typeof enLabel === 'string' && _StringTrim(enLabel)) return _StringTrim(enLabel);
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
      renderPanel(true);
    }
    return norm;
  }

  const NAV_CANDIDATE_SEL = 'button, a, [role="tab"], [role="menuitem"], [role="button"], li, div';
  const anchorTextToGroup = new _Map();
  for (let g = 0; g < anchorGroups.length; g += 1) {
    if (!_ObjectHasOwn(anchorGroups, g)) continue;
    const group = anchorGroups[g];
    if (!_ArrayIsArray(group)) continue;
    for (let i = 0; i < group.length; i += 1) {
      if (!_ObjectHasOwn(group, i)) continue;
      const candidate = normalizeText(group[i]);
      if (candidate && !_MapHas(anchorTextToGroup, candidate)) {
        _MapSet(anchorTextToGroup, candidate, g);
      }
    }
  }

  function matchAnchorGroupIndex(text) {
    const norm = normalizeText(text);
    if (!norm || norm.length > 48) return -1;
    const hit = _MapGet(anchorTextToGroup, norm);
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
      if (isInsideExcludedAncestor(el)) continue;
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
      pushSafeOwn(matchedLeaves, { el, groupIdx });
    }

    if (matchedLeaves.length < 2) return null;

    // Group matched leaves by ancestor containers up to depth 4 (handles both direct siblings and wrapped items)
    const byContainer = new _Map();
    for (let i = 0; i < matchedLeaves.length; i += 1) {
      const { el, groupIdx } = matchedLeaves[i];
      let container = el.parentElement;
      for (let depth = 0; depth < 4 && container && container !== doc.body && container !== doc.documentElement; depth += 1) {
        let rec = _MapGet(byContainer, container);
        if (!rec) {
          rec = { container, depthSum: 0, maxDepth: depth, groups: new _Set(), items: [] };
          _MapSet(byContainer, container, rec);
        }
        if (!_SetHas(rec.groups, groupIdx)) {
          _SetAdd(rec.groups, groupIdx);
          rec.depthSum += depth;
          if (depth > rec.maxDepth) rec.maxDepth = depth;
          pushSafeOwn(rec.items, { el, groupIdx });
        }
        container = container.parentElement;
      }
    }

    let best = null;
    _MapForEach(byContainer, (rec) => {
      const recSize = _SetSize(rec.groups);
      if (recSize < 2) return;
      const bestSize = best ? _SetSize(best.groups) : 0;
      if (
        !best ||
        recSize > bestSize ||
        (recSize === bestSize && rec.maxDepth < best.maxDepth) ||
        (recSize === bestSize && rec.maxDepth === best.maxDepth && rec.depthSum < best.depthSum)
      ) {
        best = rec;
      }
    });
    if (!best) return null;

    // Resolve unwrapped sibling items & true listParent inside the matched sidebar container
    const unwrappedItems = _ArrayMap(best.items, (entry) => unwrapNavItem(entry.el, entry.groupIdx, best.container));
    const listParentCounts = new _Map();
    for (let i = 0; i < unwrappedItems.length; i += 1) {
      const p = unwrappedItems[i].parentElement || best.container;
      _MapSet(listParentCounts, p, (_MapGet(listParentCounts, p) || 0) + 1);
    }
    let listParent = best.container;
    let bestParentCount = 0;
    _MapForEach(listParentCounts, (count, p) => {
      if (count > bestParentCount) {
        bestParentCount = count;
        listParent = p;
      }
    });
    const directMatchedItems = _ArrayFilter(unwrappedItems, (item) => item.parentElement === listParent);
    const matchedList = directMatchedItems.length > 0 ? directMatchedItems : unwrappedItems;

    // Walk up up to 10 levels to locate the 2-pane split container (outerSidebar + largest right-hand contentPane)
    const sidebarRect =
      typeof best.container.getBoundingClientRect === 'function' ? best.container.getBoundingClientRect() : null;
    let cur = listParent;
    let outerSidebar = best.container;
    let contentPane = null;
    const isViableContentPaneSibling = (sib, curRect, hasLayout, rightBoundary) => {
      if (!sib || sib.nodeType !== 1) return false;
      const tag = _StringToUpperCase(_String(sib.tagName || ''));
      if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'BUTTON' || tag === 'HEADER' || regexTestSafe(_HEADING_TAG_RE, tag)) {
        return false;
      }
      if (hasLayout && typeof sib.getBoundingClientRect === 'function') {
        const sibRect = sib.getBoundingClientRect();
        if (sibRect.width < 260 || sibRect.height < 200) return false;
        const horizontalOverlap = _MathMin(curRect.right, sibRect.right) - _MathMax(curRect.left, sibRect.left);
        return !(sibRect.left < rightBoundary - 24 && horizontalOverlap > _MathMin(curRect.width, sibRect.width) * 0.5);
      }
      const childCount = sib.children ? sib.children.length : 0;
      const textLen = _StringTrim(_String(sib.textContent || '')).length;
      return !(childCount === 0 && textLen < 40 && tag !== 'MAIN');
    };

    for (let depth = 0; depth < 10 && cur && cur.parentElement && cur.parentElement !== doc.documentElement; depth += 1) {
      const container = cur.parentElement;
      const curRect = typeof cur.getBoundingClientRect === 'function' ? cur.getBoundingClientRect() : null;
      const hasLayout = _Boolean(curRect && curRect.width > 0 && curRect.height > 0);
      const sidebarRight = sidebarRect && sidebarRect.width > 0 ? sidebarRect.right : 0;
      const rightBoundary = hasLayout ? _MathMax(curRect.right, sidebarRight) : 0;
      const siblings = _ArrayFilter(snapshotChildren(container.children), (child) => child !== cur);
      const viableList = _ArrayFilter(siblings, (sib) => isViableContentPaneSibling(sib, curRect, hasLayout, rightBoundary));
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
    let inactiveItem = null;
    for (let i = 0; i < matchedList.length; i += 1) {
      if (!hasVisibleBackground(matchedList[i], win) && matchAnchorGroupIndex(matchedList[i].textContent) !== 0) {
        inactiveItem = matchedList[i];
        break;
      }
    }
    if (!inactiveItem) {
      for (let i = 0; i < matchedList.length; i += 1) {
        if (!hasVisibleBackground(matchedList[i], win)) {
          inactiveItem = matchedList[i];
          break;
        }
      }
    }
    inactiveItem = inactiveItem || matchedList[matchedList.length - 1] || matchedList[0];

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
        _StringIncludes(aria, 'close') ||
        _StringIncludes(aria, '닫기') ||
        _StringIncludes(title, 'close') ||
        _StringIncludes(title, '닫기') ||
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
    const tag = _StringToUpperCase(_String(el.tagName || ''));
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

  function getDefaultActiveNavColors(explicitMode = null) {
    return resolveCurrentThemeMode(explicitMode) === THEME_MODES.LIGHT
      ? { activeBg: 'rgba(3, 105, 161, 0.12)', activeColor: '#0f172a' }
      : { activeBg: 'rgba(56, 189, 248, 0.14)', activeColor: '#f8fafc' };
  }

  function suppressNativeActiveSiblings(explicitMode = null) {
    const isLight = resolveCurrentThemeMode(explicitMode) === THEME_MODES.LIGHT;
    const defaults = getDefaultActiveNavColors(explicitMode);
    let activeBg = defaults.activeBg;
    let activeColor = defaults.activeColor;
    if (!mountedListParent) return { activeBg, activeColor };

    // Phase 1 (Read-only): collect candidate nodes and read getComputedStyle at most once per node.
    const nodesToDim = [];
    const inspectNode = (node) => {
      if (!node || node.nodeType !== 1) return;
      pushSafeOwn(nodesToDim, node);
      if (win && typeof win.getComputedStyle === 'function') {
        try {
          const cs = win.getComputedStyle(node);
          if (cs && isVisibleBgColor(cs.backgroundColor)) {
            const bgStr = _String(cs.backgroundColor || '');
            const fgStr = _String(cs.color || defaults.activeColor);
            if (isValidActiveNavColorPair(bgStr, fgStr, isLight)) {
              activeBg = bgStr;
              activeColor = fgStr;
            }
          }
        } catch (err) {
          reportSafeWarn('host-settings-ui:inspectNodeStyle', err);
        }
      }
    };

    const children = snapshotChildren(mountedListParent.children);
    for (let i = 0; i < children.length; i += 1) {
      const sib = children[i];
      if (!sib || sib.nodeType !== 1 || sib === navElement) continue;
      if (sib.getAttribute && (safeGetAttribute(sib, NAV_ATTR) === 'true' || safeGetAttribute(sib, PLUGIN_NAV_ATTR))) continue;
      inspectNode(sib);
      if (typeof sib.querySelectorAll === 'function') {
        const inners = sib.querySelectorAll('button, span, div, a');
        for (let j = 0; j < inners.length; j += 1) {
          inspectNode(inners[j]);
        }
      }
    }

    // Phase 2 (Write-only): batch inline style mutations after all style reads finish.
    for (let i = 0; i < nodesToDim.length; i += 1) {
      const node = nodesToDim[i];
      if (!node || !node.style || _MapHas(suppressedSiblingStyles, node)) continue;
      const readPriority = (prop) =>
        typeof node.style.getPropertyPriority === 'function' ? node.style.getPropertyPriority(prop) || '' : '';
      _MapSet(suppressedSiblingStyles, node, {
        bg: node.style.backgroundColor || '',
        bgPriority: readPriority('background-color'),
        color: node.style.color || '',
        colorPriority: readPriority('color'),
      });
      setImportantStyle(node, 'background-color', 'transparent');
      const safeInactiveColor = hasValidThemeContrast(navInactiveColor, isLight ? '#ffffff' : '#0d1117', 4.5)
        ? navInactiveColor
        : (isLight ? '#334155' : '#cbd5e1');
      setImportantStyle(node, 'color', safeInactiveColor);
    }
    return { activeBg, activeColor };
  }

  function restoreNativeActiveSiblings() {
    _MapForEach(suppressedSiblingStyles, (saved, node) => {
      removeStyleProp(node, 'background-color', saved.bg, saved.bgPriority);
      removeStyleProp(node, 'color', saved.color, saved.colorPriority);
    });
    _MapClear(suppressedSiblingStyles);
  }

  function updateNavVisualState(active, activeTheme) {
    if (!navElement) return;
    if (safeGetAttribute(navElement, 'role') === 'tab') {
      safeSetAttribute(navElement, 'aria-selected', active ? 'true' : 'false');
    } else if (active) {
      safeSetAttribute(navElement, 'aria-current', 'page');
    } else {
      safeRemoveAttribute(navElement, 'aria-current');
    }
    safeSetAttribute(navElement, 'data-active', active ? 'true' : 'false');
    if (active) {
      const defaults = getDefaultActiveNavColors();
      const bg = (activeTheme && activeTheme.activeBg) || defaults.activeBg;
      const fg = (activeTheme && activeTheme.activeColor) || defaults.activeColor;
      setImportantStyle(navElement, 'background-color', bg);
      setImportantStyle(navElement, 'color', fg);
    } else {
      removeStyleProp(navElement, 'background-color', '');
      removeStyleProp(navElement, 'color', '');
    }
  }

  function ensureNativeSuppressed() {
    if (_MapSize(suppressedSiblingStyles) === 0 || !lastActiveTheme) {
      lastActiveTheme = suppressNativeActiveSiblings();
    }
    return lastActiveTheme;
  }

  function updatePluginNavVisualState(selectedKey, activeTheme, selectedOwnerId, selectedPageId) {
    const defaults = getDefaultActiveNavColors();
    for (let i = 0; i < pluginNavElements.length; i += 1) {
      const el = pluginNavElements[i];
      if (!el) continue;
      const elOwner = el.getAttribute ? safeGetAttribute(el, 'data-addon-host-owner') : null;
      const elPageId = el.getAttribute ? safeGetAttribute(el, 'data-addon-host-page-id') : null;
      const key = el.getAttribute ? safeGetAttribute(el, PLUGIN_NAV_ATTR) : null;
      const active =
        selectedOwnerId !== undefined && selectedPageId !== undefined && elPageId !== null
          ? _Boolean(selectedOwnerId === elOwner && selectedPageId === elPageId)
          : _Boolean(selectedKey && key === selectedKey);
      if (safeGetAttribute(el, 'role') === 'tab') {
        safeSetAttribute(el, 'aria-selected', active ? 'true' : 'false');
      } else if (active) {
        safeSetAttribute(el, 'aria-current', 'page');
      } else {
        safeRemoveAttribute(el, 'aria-current');
      }
      safeSetAttribute(el, 'data-active', active ? 'true' : 'false');
      if (active) {
        const bg = (activeTheme && activeTheme.activeBg) || defaults.activeBg;
        const fg = (activeTheme && activeTheme.activeColor) || defaults.activeColor;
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
    const children = snapshotChildren(mountedContentPane.children);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child === paneHostElement || child === pluginPaneHostElement) continue;
      if (_WeakMapHas(savedChildDisplay, child)) {
        child.style.display = _WeakMapGet(savedChildDisplay, child);
        _WeakMapDelete(savedChildDisplay, child);
      }
    }
  }

  function hideOtherContentChildren() {
    if (!mountedContentPane) return;
    const paneRect =
      typeof mountedContentPane.getBoundingClientRect === 'function'
        ? mountedContentPane.getBoundingClientRect()
        : null;
    const children = snapshotChildren(mountedContentPane.children);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child === paneHostElement || child === pluginPaneHostElement) continue;
      if (isCloseButtonElement(child, paneRect)) {
        if (child.style) child.style.zIndex = '20';
        continue;
      }
      if (!_WeakMapHas(savedChildDisplay, child)) {
        _WeakMapSet(savedChildDisplay, child, child.style ? child.style.display || '' : '');
      }
      if (child.style) {
        child.style.display = 'none';
      }
    }
  }

  function clearFlashLater() {
    if (flashTimer) {
      if (timers.clearTimeout) timers.clearTimeout(flashTimer);
      flashTimer = null;
    }
    flashTimer = timers.setTimeout
      ? timers.setTimeout(() => {
          flashTimer = null;
          flashMessage = null;
          if (!panelRootEl || !statusBannerSlot) {
            updateStatusBannerInPlace();
            return;
          }
          const scrollSnap = collectScrollSnapshots();
          const anchorContainer = resolvePanelAnchorContainer(scrollSnap);
          const visibleAnchor = anchorContainer ? captureVisibleAnchor(panelRootEl, anchorContainer) : null;
          updateStatusBannerInPlace();
          restorePanelScroll(panelRootEl, scrollSnap, visibleAnchor, true);
        }, 2600)
      : null;
  }

  function safeCreateElement(tag) {
    if (domPrims.hasNativeDom) {
      if (!domPrims.createElement) {
        throw new _Error('ERR_UNTRUSTED_DOCUMENT');
      }
      return domPrims.createElement(doc, tag);
    }
    return doc.createElement(tag);
  }

  function safeCreateTextNode(text) {
    if (domPrims.hasNativeDom) {
      if (!domPrims.createTextNode) {
        throw new _Error('ERR_UNTRUSTED_DOCUMENT');
      }
      return domPrims.createTextNode(doc, text);
    }
    return doc.createTextNode(text);
  }

  function safeAppendChild(parent, child) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.appendChild) {
        throw new _Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.appendChild(parent, child);
    }
    return parent.appendChild(child);
  }

  function safeRemoveChild(parent, child) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.removeChild) {
        throw new _Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.removeChild(parent, child);
    }
    return parent.removeChild(child);
  }

  function safeInsertBefore(parent, child, ref) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.insertBefore) {
        throw new _Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.insertBefore(parent, child, ref);
    }
    return parent.insertBefore(child, ref);
  }

  function safeSetAttribute(el, name, value) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.setAttribute) {
        throw new _Error('ERR_UNTRUSTED_DOM_ELEMENT');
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
        reportSafeWarn('host-settings-ui:safeGetAttribute', _err);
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
    const init = _ObjectCreate(null);
    defineSafeDataProp(init, 'mode', mode);
    if (domPrims.hasNativeDom) {
      if (!domPrims.attachShadow) {
        throw new _Error('ERR_UNTRUSTED_SHADOW_HOST');
      }
      return domPrims.attachShadow(el, init);
    }
    return el.attachShadow(init);
  }

  function safeAddEventListener(el, eventName, listener, options) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.addEventListener) return;
      try {
        domPrims.addEventListener(el, eventName, listener, options);
      } catch (err) {
        reportSafeWarn(`host-settings-ui:addEventListener:${eventName}`, err);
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
      } catch (err) {
        reportSafeWarn(`host-settings-ui:removeEventListener:${eventName}`, err);
      }
      return;
    }
    if (typeof el.removeEventListener === 'function') {
      el.removeEventListener(eventName, listener, options);
    }
  }

  function isTrustedEvent(ev, expectedTarget) {
    return isTrustedUiEvent(ev, expectedTarget, domPrims);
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
    if (!_WeakMapHas(copyBtnOriginalText, triggerBtn)) {
      _WeakMapSet(copyBtnOriginalText, triggerBtn, triggerBtn.textContent);
    }
    const prev = _WeakMapGet(copyBtnOriginalText, triggerBtn);
    const existingTid = _WeakMapGet(copyBtnTimers, triggerBtn);
    if (existingTid !== undefined && existingTid !== null) {
      _SetDelete(activeCopyFlashTimers, existingTid);
      if (timers.clearTimeout) timers.clearTimeout(existingTid);
      _WeakMapDelete(copyBtnTimers, triggerBtn);
    }
    triggerBtn.textContent = ok ? t.copied : t.copyFailed;
    if (timers.setTimeout) {
      let tid = null;
      tid = timers.setTimeout(() => {
        if (tid !== null) _SetDelete(activeCopyFlashTimers, tid);
        if (_WeakMapGet(copyBtnTimers, triggerBtn) === tid) {
          _WeakMapDelete(copyBtnTimers, triggerBtn);
        }
        if (!disposed && triggerBtn && triggerBtn.isConnected) {
          triggerBtn.textContent = prev;
        }
      }, 1500);
      if (tid !== null && tid !== undefined) {
        _SetAdd(activeCopyFlashTimers, tid);
        _WeakMapSet(copyBtnTimers, triggerBtn, tid);
      }
    }
  }

  function resolveCurrentThemeMode(explicitMode = null) {
    if (explicitMode === THEME_MODES.LIGHT || explicitMode === THEME_MODES.DARK) {
      return explicitMode;
    }
    if (themeAndI18n && typeof themeAndI18n.getSnapshot === 'function') {
      try {
        const snap = themeAndI18n.getSnapshot();
        const snapMode = getOwn(snap, 'mode');
        if (snapMode === THEME_MODES.LIGHT || snapMode === THEME_MODES.DARK) {
          return snapMode;
        }
      } catch (err) {
        reportSafeWarn('host-settings-ui:resolveThemeMode', err);
      }
    }
    return THEME_MODES.DARK;
  }

  function syncHostThemeAttribute(explicitMode = null) {
    const mode = resolveCurrentThemeMode(explicitMode);
    if (paneHostElement) {
      safeSetAttribute(paneHostElement, 'data-theme', mode);
    }
    if (pluginPaneHostElement) {
      safeSetAttribute(pluginPaneHostElement, 'data-theme', mode);
    }
    if (pluginStyleEl && themeAndI18n && typeof themeAndI18n.buildTokenCss === 'function') {
      try {
        const tokenCss = themeAndI18n.buildTokenCss(mode);
        const combined = `${INLINE_PLUGIN_PANE_CSS}\n${tokenCss}\n${SCHEMA_UI_CSS}`;
        pluginStyleEl.textContent = combined;
        if (inlineHeaderStyleEl) inlineHeaderStyleEl.textContent = `${combined}\n${INLINE_HEADER_HOST_CSS}`;
        if (canvasStyleEl) canvasStyleEl.textContent = combined;
      } catch (err) {
        reportSafeWarn('host-settings-ui:syncThemeTokenCss', err);
      }
    }
  }

  function copyText(text, triggerBtn, t) {
    const tryFallbackClipboard = () => {
      if (capturedClipboard && (_ClipboardWriteTextNative || capturedClipboardWriteText)) {
        return invokePromiseSafe(
          () => {
            if (domPrims.hasNativeDom && _ClipboardWriteTextNative) {
              return _ReflectApply(_ClipboardWriteTextNative, capturedClipboard, [text]);
            }
            return _ReflectApply(capturedClipboardWriteText, capturedClipboard, [text]);
          },
          () => {
            flashCopyButton(triggerBtn, true, t);
            return true;
          },
          () => {
            flashCopyButton(triggerBtn, false, t);
            return false;
          }
        );
      }
      flashCopyButton(triggerBtn, false, t);
      return makeResolvedPromise(false);
    };

    if (hostBridge && typeof hostBridge.writeClipboardText === 'function') {
      return invokePromiseSafe(
        () => hostBridge.writeClipboardText(text),
        (res) => {
          if (getOwn(res, 'ok') === true) {
            flashCopyButton(triggerBtn, true, t);
            return true;
          }
          return tryFallbackClipboard();
        },
        () => tryFallbackClipboard()
      );
    }
    return tryFallbackClipboard();
  }

  function handleCopyBridgeSecret(triggerBtn, methodName, t) {
    if (!hostBridge || typeof hostBridge[methodName] !== 'function') {
      flashCopyButton(triggerBtn, false, t);
      return makeResolvedPromise(false);
    }
    return invokePromiseSafe(
      () => hostBridge[methodName](),
      (res) => {
        const ok = _Boolean(getOwn(res, 'ok') === true);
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

  function formatSafeBridgeError(errVal, t) {
    const raw = typeof errVal === 'string' ? _StringTrim(errVal) : '';
    if (!raw) return t.bridgeSaveError;
    const mapped = resolveActionErrorReason(raw, t);
    if (mapped && mapped !== raw) return mapped;
    return regexTestSafe(_SAFE_ERR_CODE_RE, raw) ? raw : t.bridgeSaveError;
  }

  function runBridgeConfigMutation(invokeFn, successMsg, t) {
    if (bridgeBusy) {
      return makeResolvedPromise(undefined);
    }
    bridgeBusy = true;
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      bridgeBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      invokeFn,
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) {
          setLastState(nextState);
          if (getOwn(res, 'ok') === true) {
            bridgeDraft = null;
            bridgeDraftDirty = false;
            bridgePortError = null;
          }
        }
        if (getOwn(res, 'ok') === true) {
          if (mySeq === stateSeq) {
            flashMessage = successMsg;
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.bridgeSaveError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.bridgeSaveError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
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
    const remoteBundleState = getOwn(lastState, 'remoteBundle');
    if (
      typeof hostBridge?.rebuildRemoteBundle !== 'function' ||
      rebuildBusy ||
      getOwn(remoteBundleState, 'canRebuildInApp') === false
    ) {
      return makeResolvedPromise(undefined);
    }
    rebuildBusy = true;
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      rebuildBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.rebuildRemoteBundle(),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        if (getOwn(res, 'ok') === true) {
          if (mySeq === stateSeq) {
            flashMessage = formatErrDetail(t.rebuildSuccess, getOwn(res, 'buildSha8'));
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.rebuildError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.rebuildError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleToggleRemote(addon, nextEnabled, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    if (typeof hostBridge?.setRemoteAddonPreference !== 'function' || !addonPluginId || _SetHas(pendingToggleIds, addonPluginId)) {
      return makeResolvedPromise(undefined);
    }
    _SetAdd(pendingToggleIds, addonPluginId);
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      _SetDelete(pendingToggleIds, addonPluginId);
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.setRemoteAddonPreference(addonPluginId, nextEnabled),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (getOwn(res, 'ok') === true && nextState) {
          if (mySeq === stateSeq) {
            setLastState(nextState);
            flashMessage = t.remotePrefsSaved;
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.saveError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.saveError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleApproveAddon(addon, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    if (typeof hostBridge?.approveAddonTrust !== 'function' || !addonPluginId || _SetHas(pendingTrustIds, addonPluginId)) {
      return makeResolvedPromise(undefined);
    }
    _SetAdd(pendingTrustIds, addonPluginId);
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      _SetDelete(pendingTrustIds, addonPluginId);
      if (!disposed && isOpen) renderPanel();
    };
    const approveOpts = _ObjectCreate(null);
    const addonRendererMode = getOwn(addon, 'rendererMode');
    const liveRendererSha = getOwn(addon, 'liveRendererBundleSha256');
    const liveMainHookSha = getOwn(addon, 'liveMainHookBundleSha256');
    if (addonRendererMode === RENDERER_ENTRY_MODES.BUNDLE && liveRendererSha) {
      defineSafeDataProp(approveOpts, 'expectedRendererBundleSha256', liveRendererSha);
    } else if (!addonRendererMode && liveRendererSha) {
      defineSafeDataProp(approveOpts, 'expectedRendererBundleSha256', liveRendererSha);
    }
    if (liveMainHookSha) {
      defineSafeDataProp(approveOpts, 'expectedMainHookBundleSha256', liveMainHookSha);
    }
    const opts = _ObjectKeys(approveOpts).length > 0 ? approveOpts : undefined;
    return invokePromiseSafe(
      () => hostBridge.approveAddonTrust(addonPluginId, opts),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        if (getOwn(res, 'ok') === true) {
          if (mySeq === stateSeq) {
            confirmTrustPluginId = null;
            confirmRevokePluginId = null;
            flashMessage = t.trustApprovedSuccess;
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.trustApproveError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.trustApproveError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleRevokeAddon(addon, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    if (typeof hostBridge?.revokeAddonTrust !== 'function' || !addonPluginId || _SetHas(pendingTrustIds, addonPluginId)) {
      return makeResolvedPromise(undefined);
    }
    _SetAdd(pendingTrustIds, addonPluginId);
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      _SetDelete(pendingTrustIds, addonPluginId);
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.revokeAddonTrust(addonPluginId),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        if (getOwn(res, 'ok') === true) {
          if (mySeq === stateSeq) {
            confirmRevokePluginId = null;
            confirmTrustPluginId = null;
            flashMessage = t.trustRevokedSuccess;
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.trustRevokeError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.trustRevokeError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleInstallFromGitHub(t) {
    if (typeof hostBridge?.installAddonFromGitHub !== 'function' || githubInstallBusy) {
      return makeResolvedPromise(undefined);
    }
    const cleanUrl = _StringTrim(_String(githubRepoInput || ''));
    if (!cleanUrl) {
      lastError = t.githubInstallEmpty;
      renderPanel();
      return makeResolvedPromise(undefined);
    }
    githubInstallBusy = true;
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      githubInstallBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.installAddonFromGitHub(cleanUrl),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        if (getOwn(res, 'ok') === true) {
          githubRepoInput = '';
          githubInputClearPending = true;
          if (mySeq === stateSeq) {
            const resRequiresTrust = getOwn(res, 'requiresTrustApproval');
            const resPluginId = getOwn(res, 'pluginId');
            if (resRequiresTrust && resPluginId) {
              confirmTrustPluginId = resPluginId;
              confirmRevokePluginId = null;
              flashMessage = t.githubInstallSuccessNeedsTrust;
            } else {
              flashMessage = t.githubInstallSuccessActive;
            }
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.githubInstallError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.githubInstallError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleCheckUpdates(t) {
    if (typeof hostBridge?.checkHostUpdates !== 'function' || updateCheckBusy) {
      return makeResolvedPromise(undefined);
    }
    updateCheckBusy = true;
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      updateCheckBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.checkHostUpdates(makeNullProtoObj({ target: UPDATE_TARGETS.ALL })),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        if (getOwn(res, 'ok') === true) {
          if (mySeq === stateSeq) {
            flashMessage = t.updatesCheckedFlash;
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.updatesCheckError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.updatesCheckError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleApplyHostUpdate(t) {
    if (typeof hostBridge?.applyHostUpdate !== 'function' || hostUpdateBusy) {
      return makeResolvedPromise(undefined);
    }
    hostUpdateBusy = true;
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      hostUpdateBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.applyHostUpdate(),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        const resVersion = getOwn(res, 'version');
        if (getOwn(res, 'ok') === true && getOwn(res, 'applied')) {
          if (mySeq === stateSeq) {
            flashMessage = formatErrDetail(t.hostUpdateSuccess, resVersion ? `v${resVersion}` : null);
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.hostUpdateError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.hostUpdateError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleApplyPluginUpdate(addon, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    if (typeof hostBridge?.applyPluginUpdate !== 'function' || !addonPluginId || _SetHas(pendingPluginUpdateIds, addonPluginId)) {
      return makeResolvedPromise(undefined);
    }
    _SetAdd(pendingPluginUpdateIds, addonPluginId);
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      _SetDelete(pendingPluginUpdateIds, addonPluginId);
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.applyPluginUpdate(addonPluginId),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        if (getOwn(res, 'ok') === true) {
          if (mySeq === stateSeq) {
            if (getOwn(res, 'requiresTrustApproval')) {
              confirmTrustPluginId = addonPluginId;
              confirmRevokePluginId = null;
              flashMessage = t.pluginUpdateNeedsTrust;
            } else {
              const resVersion = getOwn(res, 'version');
              flashMessage = formatErrDetail(t.pluginUpdateSuccess, resVersion ? `v${resVersion}` : null);
            }
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.pluginUpdateError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.pluginUpdateError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleUpdateTrustedSources(patch, t, opts) {
    const clearOwner = getOwn(opts, 'clearOwner') === true;
    const clearRepo = getOwn(opts, 'clearRepo') === true;
    if (typeof hostBridge?.updateTrustedSources !== 'function' || trustedSourcesBusy) {
      return makeResolvedPromise(undefined);
    }
    trustedSourcesBusy = true;
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      trustedSourcesBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.updateTrustedSources(patch),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        if (getOwn(res, 'ok') === true) {
          if (clearOwner) trustedOwnerInput = '';
          if (clearRepo) {
            trustedRepoInput = '';
            trustedRepoPemInput = '';
          }
          if (mySeq === stateSeq) {
            flashMessage = t.trustedSourcesSaved;
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.trustedSourcesError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.trustedSourcesError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function handleBindPluginSource(addon, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    if (typeof hostBridge?.bindPluginUpdateSource !== 'function' || !addonPluginId || bindSourceBusy) {
      return makeResolvedPromise(undefined);
    }
    const cleanRepo = _StringTrim(_String(bindSourceInput || ''));
    if (!cleanRepo) {
      lastError = t.githubInstallEmpty;
      renderPanel();
      return makeResolvedPromise(undefined);
    }
    bindSourceBusy = true;
    stateSeq += 1;
    const mySeq = stateSeq;
    lastError = null;
    renderPanel();
    const finish = () => {
      bindSourceBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.bindPluginUpdateSource(addonPluginId, cleanRepo),
      (res) => {
        const nextState = getOwn(res, 'state');
        if (nextState && mySeq === stateSeq) setLastState(nextState);
        if (getOwn(res, 'ok') === true) {
          bindSourcePluginId = null;
          bindSourceInput = '';
          if (mySeq === stateSeq) {
            flashMessage = t.sourceBoundSuccess;
            clearFlashLater();
          }
        } else if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.sourceBindError, resolveActionErrorReason(getOwn(res, 'reason'), t));
        }
        finish();
      },
      (err) => {
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.sourceBindError, resolveActionErrorReason(readOwnErrorMessage(err), t));
        }
        finish();
      }
    );
  }

  function createEl(tag, className, text) {
    const el = safeCreateElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = _String(text);
    return el;
  }

  function appendHostUpdateCard(root, t) {
    const rawUpd = getOwn(lastState, 'updates');
    const upd = rawUpd && typeof rawUpd === 'object' ? rawUpd : null;
    if (!upd && typeof hostBridge?.checkHostUpdates !== 'function') return;
    const rawHostUpd = getOwn(upd, 'host');
    const hostUpd = rawHostUpd && typeof rawHostUpd === 'object' ? rawHostUpd : _ObjectCreate(null);
    const rawTs = getOwn(upd, 'trustedSources');
    const ts = rawTs && typeof rawTs === 'object' ? rawTs : null;
    const rawAutoUpdate = getOwn(ts, 'autoUpdate');
    const autoEnabled = rawAutoUpdate && typeof rawAutoUpdate === 'object' ? _Boolean(getOwn(rawAutoUpdate, 'enabled')) : true;
    const rawStaged = getOwn(upd, 'pendingHostRestart');
    const staged = rawStaged && typeof rawStaged === 'object' ? rawStaged : null;
    const hasAvail = _Boolean(getOwn(hostUpd, 'updateAvailable'));
    const latestVersion = getOwn(hostUpd, 'latestVersion');
    const stagedVersion = getOwn(staged, 'version');
    const stagedSha8 = getOwn(staged, 'buildSha8');

    const card = createEl('div', hasAvail ? 'ah-update-card ah-update-card--avail' : 'ah-update-card');
    safeSetAttribute(card, 'data-ah-section', 'host-updates');

    const head = createEl('div', 'ah-sync-head');
    const titleWrap = createEl('div', 'ah-addon-top');
    safeAppendChild(titleWrap, createEl('h3', 'ah-sync-title', t.updateCardTitle));
    if (staged) {
      safeAppendChild(titleWrap, createBadge(`v${stagedVersion}`, 'ok', true));
    } else if (hasAvail) {
      safeAppendChild(titleWrap, createBadge(`${t.hostUpdateAvailLabel}: v${latestVersion}`, 'ok', true));
    } else {
      safeAppendChild(titleWrap, createBadge(t.hostUpToDateLabel, 'neutral'));
    }
    safeAppendChild(head, titleWrap);

    const controls = createEl('div', 'ah-addon-actions');
    if (typeof hostBridge?.updateTrustedSources === 'function') {
      const autoLabel = createEl('span', 'ah-toggle-label', t.autoUpdateToggle);
      safeAppendChild(controls, autoLabel);
      const autoSwitch = createEl('button', 'ah-switch');
      safeSetAttribute(autoSwitch, 'type', 'button');
      safeSetAttribute(autoSwitch, 'role', 'switch');
      safeSetAttribute(autoSwitch, 'aria-label', t.autoUpdateToggle);
      safeSetAttribute(autoSwitch, 'aria-checked', autoEnabled ? 'true' : 'false');
      safeSetAttribute(autoSwitch, 'data-ah-auto-update-toggle', '1');
      autoSwitch.disabled = trustedSourcesBusy;
      safeAppendChild(autoSwitch, createEl('span', 'ah-switch-thumb'));
      onTrusted(autoSwitch, 'click', () => {
        void handleUpdateTrustedSources(
          makeNullProtoObj({ autoUpdate: makeNullProtoObj({ enabled: !autoEnabled }) }),
          t
        );
      });
      safeAppendChild(controls, autoSwitch);
    }

    if (typeof hostBridge?.checkHostUpdates === 'function') {
      const checkBtn = createEl('button', 'ah-btn', updateCheckBusy ? t.checkingUpdatesBtn : t.checkUpdatesBtn);
      safeSetAttribute(checkBtn, 'type', 'button');
      safeSetAttribute(checkBtn, 'data-ah-check-updates', '1');
      checkBtn.disabled = updateCheckBusy;
      onTrusted(checkBtn, 'click', () => {
        void handleCheckUpdates(t);
      });
      safeAppendChild(controls, checkBtn);
    }

    if (hasAvail && typeof hostBridge?.applyHostUpdate === 'function') {
      const applyBtn = createEl(
        'button',
        'ah-btn ah-btn-primary',
        hostUpdateBusy ? t.updatingHostBtn : `${t.updateHostBtn} v${latestVersion}`
      );
      safeSetAttribute(applyBtn, 'type', 'button');
      safeSetAttribute(applyBtn, 'data-ah-apply-host-update', '1');
      applyBtn.disabled = hostUpdateBusy;
      onTrusted(applyBtn, 'click', () => {
        void handleApplyHostUpdate(t);
      });
      safeAppendChild(controls, applyBtn);
    }

    safeAppendChild(head, controls);
    safeAppendChild(card, head);

    const metaRow = createEl('div', 'ah-update-meta');
    const hostInfo = getOwn(lastState, 'host');
    const curVer = getOwn(hostInfo, 'version') || getOwn(hostUpd, 'currentVersion') || HOST_VERSION;
    safeAppendChild(metaRow, createEl('span', null, `${t.hostLabel} v${curVer}`));
    const hostUpdSource = getOwn(hostUpd, 'source');
    if (hostUpdSource) {
      safeAppendChild(metaRow, createEl('span', null, `· ${hostUpdSource}`));
    }
    const lastCheckedAt = getOwn(upd, 'lastCheckedAt');
    const checkedLabel = lastCheckedAt ? `${t.lastCheckedPrefix}: ${lastCheckedAt}` : `${t.lastCheckedPrefix}: ${t.neverChecked}`;
    safeAppendChild(metaRow, createEl('span', null, `· ${checkedLabel}`));
    safeAppendChild(card, metaRow);

    if (staged) {
      const restartBanner = createEl('div', 'ah-banner ah-banner--ok', `${t.hostRestartBannerPrefix} v${stagedVersion} (${stagedSha8})`);
      safeSetAttribute(restartBanner, 'data-ah-restart-required', '1');
      safeAppendChild(card, restartBanner);
    }

    safeAppendChild(root, card);
  }

  function appendTrustedSourcesSection(card, t) {
    const rawUpd = getOwn(lastState, 'updates');
    const upd = rawUpd && typeof rawUpd === 'object' ? rawUpd : null;
    const rawTs = getOwn(upd, 'trustedSources');
    const ts = rawTs && typeof rawTs === 'object' ? rawTs : null;
    if (!ts && typeof hostBridge?.updateTrustedSources !== 'function') return;

    const headRow = createEl('div', 'ah-addon-actions');
    const toggleBtn = createEl('button', 'ah-btn', t.trustedSourcesToggle);
    safeSetAttribute(toggleBtn, 'type', 'button');
    safeSetAttribute(toggleBtn, 'data-ah-trusted-sources-toggle', '1');
    safeSetAttribute(toggleBtn, 'aria-expanded', trustedSourcesOpen ? 'true' : 'false');
    onTrusted(toggleBtn, 'click', () => {
      trustedSourcesOpen = !trustedSourcesOpen;
      renderPanel();
    });
    safeAppendChild(headRow, toggleBtn);
    safeAppendChild(card, headRow);

    if (!trustedSourcesOpen) return;

    const panel = createEl('div', 'ah-trusted-sources');
    safeSetAttribute(panel, 'data-ah-trusted-sources-panel', '1');
    safeAppendChild(panel, createEl('p', 'ah-sync-desc', t.trustedSourcesDesc));

    const rawOwners = getOwn(ts, 'trustedOwners');
    const owners = _ArrayIsArray(rawOwners) ? rawOwners : [];
    safeAppendChild(panel, createEl('div', 'ah-field-label', t.trustedOwnersLabel));
    const ownerChips = createEl('div', 'ah-source-chips');
    for (let i = 0; i < owners.length; i += 1) {
      if (!_ObjectHasOwn(owners, i)) continue;
      const ownerName = owners[i];
      const chip = createEl('span', 'ah-source-chip');
      safeAppendChild(chip, safeCreateTextNode(ownerName));
      if (typeof hostBridge?.updateTrustedSources === 'function') {
        const rm = createEl('button', 'ah-source-chip-remove', '×');
        safeSetAttribute(rm, 'type', 'button');
        safeSetAttribute(rm, 'aria-label', `${t.removeSourceBtn} ${ownerName}`);
        safeSetAttribute(rm, 'data-ah-remove-owner', ownerName);
        rm.disabled = trustedSourcesBusy;
        onTrusted(rm, 'click', () => {
          void handleUpdateTrustedSources(makeNullProtoObj({ removeOwner: ownerName }), t);
        });
        safeAppendChild(chip, rm);
      }
      safeAppendChild(ownerChips, chip);
    }
    safeAppendChild(panel, ownerChips);

    if (typeof hostBridge?.updateTrustedSources === 'function') {
      const addOwnerRow = createEl('div', 'ah-install-row');
      const ownerInput = safeCreateElement('input');
      ownerInput.className = 'ah-input';
      ownerInput.type = 'text';
      ownerInput.value = trustedOwnerInput;
      ownerInput.disabled = trustedSourcesBusy;
      safeSetAttribute(ownerInput, 'placeholder', t.addOwnerPlaceholder);
      safeSetAttribute(ownerInput, 'aria-label', t.trustedOwnersLabel || t.addOwnerPlaceholder);
      safeSetAttribute(ownerInput, 'data-ah-add-owner-input', '1');
      safeSetAttribute(ownerInput, 'spellcheck', 'false');
      onTrusted(ownerInput, 'input', () => {
        trustedOwnerInput = ownerInput.value;
      });
      safeAppendChild(addOwnerRow, ownerInput);
      const addOwnerBtn = createEl('button', 'ah-btn', t.addOwnerBtn);
      safeSetAttribute(addOwnerBtn, 'type', 'button');
      safeSetAttribute(addOwnerBtn, 'data-ah-add-owner-btn', '1');
      addOwnerBtn.disabled = trustedSourcesBusy;
      onTrusted(addOwnerBtn, 'click', () => {
        const val = _StringTrim(_String(ownerInput.value || ''));
        if (!val) return;
        void handleUpdateTrustedSources(makeNullProtoObj({ addOwner: val }), t, { clearOwner: true });
      });
      safeAppendChild(addOwnerRow, addOwnerBtn);
      safeAppendChild(panel, addOwnerRow);
    }

    const rawRepos = getOwn(ts, 'trustedRepos');
    const repos = _ArrayIsArray(rawRepos) ? rawRepos : [];
    safeAppendChild(panel, createEl('div', 'ah-field-label', t.trustedReposLabel));
    const repoChips = createEl('div', 'ah-source-chips');
    for (let i = 0; i < repos.length; i += 1) {
      if (!_ObjectHasOwn(repos, i)) continue;
      const rec = repos[i];
      const recRepo = getOwn(rec, 'repo');
      if (!rec || !recRepo) continue;
      const chip = createEl('span', 'ah-source-chip');
      const label = getOwn(rec, 'publicKeyPem') ? `${recRepo} [Ed25519]` : recRepo;
      safeAppendChild(chip, safeCreateTextNode(label));
      if (typeof hostBridge?.updateTrustedSources === 'function') {
        const rm = createEl('button', 'ah-source-chip-remove', '×');
        safeSetAttribute(rm, 'type', 'button');
        safeSetAttribute(rm, 'aria-label', `${t.removeSourceBtn} ${recRepo}`);
        safeSetAttribute(rm, 'data-ah-remove-repo', recRepo);
        rm.disabled = trustedSourcesBusy;
        onTrusted(rm, 'click', () => {
          void handleUpdateTrustedSources(makeNullProtoObj({ removeRepo: recRepo }), t);
        });
        safeAppendChild(chip, rm);
      }
      safeAppendChild(repoChips, chip);
    }
    safeAppendChild(panel, repoChips);

    if (typeof hostBridge?.updateTrustedSources === 'function') {
      const addRepoRow = createEl('div', 'ah-install-row');
      const repoInput = safeCreateElement('input');
      repoInput.className = 'ah-input';
      repoInput.type = 'text';
      repoInput.value = trustedRepoInput;
      repoInput.disabled = trustedSourcesBusy;
      safeSetAttribute(repoInput, 'placeholder', t.addRepoPlaceholder);
      safeSetAttribute(repoInput, 'aria-label', t.trustedReposLabel || t.addRepoPlaceholder);
      safeSetAttribute(repoInput, 'data-ah-add-repo-input', '1');
      safeSetAttribute(repoInput, 'spellcheck', 'false');
      onTrusted(repoInput, 'input', () => {
        trustedRepoInput = repoInput.value;
      });
      safeAppendChild(addRepoRow, repoInput);

      const pemInput = safeCreateElement('input');
      pemInput.className = 'ah-input';
      pemInput.type = 'text';
      pemInput.value = trustedRepoPemInput;
      pemInput.disabled = trustedSourcesBusy;
      safeSetAttribute(pemInput, 'placeholder', t.addRepoPemPlaceholder);
      safeSetAttribute(pemInput, 'aria-label', t.addRepoPemPlaceholder);
      safeSetAttribute(pemInput, 'data-ah-add-repo-pem', '1');
      safeSetAttribute(pemInput, 'spellcheck', 'false');
      onTrusted(pemInput, 'input', () => {
        trustedRepoPemInput = pemInput.value;
      });
      safeAppendChild(addRepoRow, pemInput);

      const addRepoBtn = createEl('button', 'ah-btn', t.addRepoBtn);
      safeSetAttribute(addRepoBtn, 'type', 'button');
      safeSetAttribute(addRepoBtn, 'data-ah-add-repo-btn', '1');
      addRepoBtn.disabled = trustedSourcesBusy;
      onTrusted(addRepoBtn, 'click', () => {
        const slug = _StringTrim(_String(repoInput.value || ''));
        if (!slug) return;
        const pem = _StringTrim(_String(pemInput.value || ''));
        const addRepoEntry = pem
          ? makeNullProtoObj({ repo: slug, publicKeyPem: pem, requireSignature: true })
          : makeNullProtoObj({ repo: slug });
        void handleUpdateTrustedSources(
          makeNullProtoObj({ addRepo: addRepoEntry }),
          t,
          { clearRepo: true }
        );
      });
      safeAppendChild(addRepoRow, addRepoBtn);
      safeAppendChild(panel, addRepoRow);
    }

    safeAppendChild(card, panel);
  }

  function buildBindSourceStrip(addon, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    const box = createEl('div', 'ah-bind-strip');
    safeSetAttribute(box, 'data-ah-bind-strip', addonPluginId);
    const input = safeCreateElement('input');
    input.className = 'ah-input';
    input.type = 'text';
    input.value = bindSourceInput;
    input.disabled = bindSourceBusy;
    safeSetAttribute(input, 'placeholder', t.bindSourcePlaceholder);
    safeSetAttribute(input, 'aria-label', t.bindSourcePlaceholder);
    safeSetAttribute(input, 'data-ah-bind-input', addonPluginId);
    safeSetAttribute(input, 'spellcheck', 'false');
    onTrusted(input, 'input', () => {
      bindSourceInput = input.value;
    });
    safeAppendChild(box, input);

    const saveBtn = createEl('button', 'ah-btn ah-btn-primary', t.bindSourceSaveBtn);
    safeSetAttribute(saveBtn, 'type', 'button');
    safeSetAttribute(saveBtn, 'data-ah-bind-save', addonPluginId);
    saveBtn.disabled = bindSourceBusy;
    onTrusted(saveBtn, 'click', () => {
      bindSourceInput = input.value;
      void handleBindPluginSource(addon, t);
    });
    safeAppendChild(box, saveBtn);

    const cancelBtn = createEl('button', 'ah-btn', t.cancel);
    safeSetAttribute(cancelBtn, 'type', 'button');
    safeSetAttribute(cancelBtn, 'data-ah-bind-cancel', addonPluginId);
    cancelBtn.disabled = bindSourceBusy;
    onTrusted(cancelBtn, 'click', () => {
      bindSourcePluginId = null;
      renderPanel();
    });
    safeAppendChild(box, cancelBtn);
    return box;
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
    safeSetAttribute(urlInput, 'spellcheck', 'false');
    let urlComposing = false;
    let urlCompositionEndAt = 0;
    onTrusted(urlInput, 'compositionstart', () => {
      urlComposing = true;
    });
    onTrusted(urlInput, 'compositionend', () => {
      urlComposing = false;
      urlCompositionEndAt = _DateNow();
    });
    onTrusted(urlInput, 'input', () => {
      githubInputClearPending = false;
      githubRepoInput = urlInput.value;
      if (lastError === t.githubInstallEmpty) {
        lastError = null;
        safeRemoveAttribute(urlInput, 'aria-invalid');
        safeRemoveAttribute(urlInput, 'aria-describedby');
      }
    });
    if (lastError === t.githubInstallEmpty) {
      safeSetAttribute(urlInput, 'aria-invalid', 'true');
      safeSetAttribute(urlInput, 'aria-describedby', 'ah-github-url-err');
    }
    onTrusted(urlInput, 'keydown', (ev) => {
      const evComposing = readEventPropSafe(ev, 'isComposing', domPrims.keyIsComposingGet, false) === true;
      const evKeyCode = readEventPropSafe(ev, 'keyCode', domPrims.keyKeyCodeGet, 0);
      const evKey = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
      if (urlComposing || evComposing || evKeyCode === 229 || _DateNow() - urlCompositionEndAt < 50) return;
      if (evKey === 'Enter') {
        safePreventDefault(ev, domPrims);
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
    if (lastError === t.githubInstallEmpty) {
      const urlErrEl = createEl('p', 'ah-inline-field-err', t.githubInstallEmpty);
      safeSetAttribute(urlErrEl, 'id', 'ah-github-url-err');
      safeSetAttribute(urlErrEl, 'role', 'alert');
      safeAppendChild(card, urlErrEl);
    }
    appendTrustedSourcesSection(card, t);
    safeAppendChild(root, card);
  }

  function buildTrustReviewStrip(addon, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    const isTrustPending = _SetHas(pendingTrustIds, addonPluginId);
    const box = createEl('div', 'ah-trust-confirm');
    safeSetAttribute(box, 'data-ah-trust-confirm', addonPluginId);
    const titleText =
      getOwn(addon, 'approvedRendererBundleSha256') || getOwn(addon, 'approvedMainHookBundleSha256')
        ? t.trustConfirmTitleChanged
        : t.trustConfirmTitleNew;
    safeAppendChild(box, createEl('div', 'ah-trust-confirm-title', titleText));
    const liveRendererSha = getOwn(addon, 'liveRendererBundleSha256');
    const liveMainHookSha = getOwn(addon, 'liveMainHookBundleSha256');
    if (liveRendererSha) {
      safeAppendChild(box, createEl('div', 'ah-trust-sha', `${t.trustConfirmShaLabel}: ${liveRendererSha}`));
    }
    if (liveMainHookSha) {
      safeAppendChild(
        box,
        createEl('div', 'ah-trust-sha', `${t.trustConfirmMainHookShaLabel}: ${liveMainHookSha}`)
      );
    }
    if (getOwn(addon, 'hasMainHook') || liveMainHookSha) {
      safeAppendChild(box, createEl('div', 'ah-trust-confirm-title', t.trustConfirmMainHookWarning));
    }
    const actionsRow = createEl('div', 'ah-trust-confirm-actions');
    const confirmBtn = createEl(
      'button',
      'ah-btn ah-btn-warn',
      isTrustPending ? t.approvingTrust : t.confirmApproveTrust
    );
    safeSetAttribute(confirmBtn, 'type', 'button');
    safeSetAttribute(confirmBtn, 'data-ah-approve-confirm', addonPluginId);
    confirmBtn.disabled = isTrustPending;
    onTrusted(confirmBtn, 'click', () => {
      void handleApproveAddon(addon, t);
    });
    safeAppendChild(actionsRow, confirmBtn);
    const cancelBtn = createEl('button', 'ah-btn', t.cancel);
    safeSetAttribute(cancelBtn, 'type', 'button');
    safeSetAttribute(cancelBtn, 'data-ah-approve-cancel', addonPluginId);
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
    const addonPluginId = getOwn(addon, 'pluginId');
    const isTrustPending = _SetHas(pendingTrustIds, addonPluginId);
    const box = createEl('div', 'ah-trust-confirm ah-trust-confirm--revoke');
    safeSetAttribute(box, 'data-ah-revoke-confirm-box', addonPluginId);
    const actionsRow = createEl('div', 'ah-trust-confirm-actions');
    const confirmBtn = createEl(
      'button',
      'ah-btn ah-btn-danger',
      isTrustPending ? t.revokingTrust : t.confirmRevokeTrust
    );
    safeSetAttribute(confirmBtn, 'type', 'button');
    safeSetAttribute(confirmBtn, 'data-ah-revoke-confirm', addonPluginId);
    confirmBtn.disabled = isTrustPending;
    onTrusted(confirmBtn, 'click', () => {
      void handleRevokeAddon(addon, t);
    });
    safeAppendChild(actionsRow, confirmBtn);
    const cancelBtn = createEl('button', 'ah-btn', t.cancel);
    safeSetAttribute(cancelBtn, 'type', 'button');
    safeSetAttribute(cancelBtn, 'data-ah-revoke-cancel', addonPluginId);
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
    safeAppendChild(badge, safeCreateTextNode(_String(text)));
    return badge;
  }

  function readScrollOffset(el, axis) {
    if (!el) return 0;
    try {
      let getter = null;
      if (domPrims.hasNativeDom) {
        getter = axis === 'scrollTop' ? domPrims.scrollTopGet : domPrims.scrollLeftGet;
      }
      const val = getter ? getter(el) : el[axis];
      return _NumberIsFinite(val) && val > 0 ? val : 0;
    } catch (_err) {
      reportSafeWarn('host-settings-ui:readScrollOffset', _err);
      return 0;
    }
  }

  function writeScrollOffset(el, axis, value) {
    if (!el) return;
    const clamped = _NumberIsFinite(value) && value > 0 ? value : 0;
    try {
      let setter = null;
      if (domPrims.hasNativeDom) {
        setter = axis === 'scrollTop' ? domPrims.scrollTopSet : domPrims.scrollLeftSet;
      }
      if (setter) setter(el, clamped);
      else el[axis] = clamped;
    } catch (err) {
      reportSafeWarn(`host-settings-ui:writeScrollOffset:${axis}`, err);
    }
  }

  function readElementRect(el) {
    if (!el) return null;
    try {
      let rect = null;
      if (domPrims.hasNativeDom && domPrims.getBoundingClientRect) {
        rect = domPrims.getBoundingClientRect(el);
      } else if (typeof el.getBoundingClientRect === 'function') {
        rect = el.getBoundingClientRect();
      }
      return rect && _NumberIsFinite(rect.top) ? rect : null;
    } catch (_err) {
      reportSafeWarn('host-settings-ui:readElementRect', _err);
      return null;
    }
  }

  function collectScrollSnapshots() {
    const ancestors = [];
    let cur = mountedContentPane;
    for (let i = 0; i < 4 && cur && cur !== doc?.body && cur !== doc?.documentElement; i += 1) {
      const top = readScrollOffset(cur, 'scrollTop');
      const left = readScrollOffset(cur, 'scrollLeft');
      if (top > 0 || left > 0) {
        pushSafeOwn(ancestors, { el: cur, top, left });
      }
      cur = cur.parentElement;
    }
    return {
      rootTop: readScrollOffset(panelRootEl, 'scrollTop'),
      rootLeft: readScrollOffset(panelRootEl, 'scrollLeft'),
      ancestors,
    };
  }

  function collectAnchorNodes(rootEl, out) {
    if (!rootEl || !rootEl.children) return;
    const children = rootEl.children;
    for (let i = 0; i < children.length; i += 1) {
      const ch = children[i];
      const pluginId = safeGetAttribute(ch, 'data-plugin-id');
      if (pluginId) {
        pushSafeOwn(out, { el: ch, attr: 'data-plugin-id', val: pluginId });
        continue;
      }
      const section = safeGetAttribute(ch, 'data-ah-section');
      if (section) {
        pushSafeOwn(out, { el: ch, attr: 'data-ah-section', val: section });
        continue;
      }
      if (ch.className === 'ah-addon-list') {
        collectAnchorNodes(ch, out);
      }
    }
  }

  function captureVisibleAnchor(rootEl, scrollContainer) {
    const containerRect = readElementRect(scrollContainer);
    if (!containerRect || !rootEl) return null;
    const nodes = [];
    collectAnchorNodes(rootEl, nodes);
    for (let i = 0; i < nodes.length; i += 1) {
      const item = nodes[i];
      const rect = readElementRect(item.el);
      if (!rect) continue;
      const bottom = _NumberIsFinite(rect.bottom) ? rect.bottom : rect.top + 1;
      if (bottom > containerRect.top) {
        return {
          scrollContainer,
          attr: item.attr,
          val: item.val,
          prevRelTop: rect.top - containerRect.top,
        };
      }
    }
    return null;
  }

  function compensateAnchorShift(rootEl, anchor) {
    const nextContainerRect = readElementRect(anchor.scrollContainer);
    if (!nextContainerRect) return;
    const nodes = [];
    collectAnchorNodes(rootEl, nodes);
    for (let i = 0; i < nodes.length; i += 1) {
      const item = nodes[i];
      if (item.attr !== anchor.attr || item.val !== anchor.val) continue;
      const nextRect = readElementRect(item.el);
      if (!nextRect) return;
      const delta = nextRect.top - nextContainerRect.top - anchor.prevRelTop;
      if (_MathAbs(delta) >= 1) {
        const curTop = readScrollOffset(anchor.scrollContainer, 'scrollTop');
        writeScrollOffset(anchor.scrollContainer, 'scrollTop', curTop + delta);
      }
      return;
    }
  }

  function getActiveEditableInPanel() {
    if (!panelRootEl) return null;
    const active = (shadowRoot && shadowRoot.activeElement) || (doc && doc.activeElement) || null;
    if (!active || active.nodeType !== 1) return null;
    const tag = _StringToUpperCase(_String(active.tagName || ''));
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return null;
    let cur = active;
    while (cur && cur !== panelRootEl) {
      cur = cur.parentNode || cur.parentElement || null;
    }
    return cur === panelRootEl ? active : null;
  }

  function syncBridgeDisabledInPlace() {
    if (!panelRootEl || typeof panelRootEl.querySelectorAll !== 'function') return;
    const controls = panelRootEl.querySelectorAll(
      '[data-ah-bridge-port], [data-ah-bridge-bind], [data-ah-bridge-public-url], [data-ah-bridge-save], [data-ah-bridge-toggle], [data-ah-bridge-rotate-token]'
    );
    for (let i = 0; i < controls.length; i += 1) {
      const c = controls[i];
      if (c && 'disabled' in c) {
        c.disabled = bridgeBusy;
      }
    }
  }

  function syncPendingActionControlsInPlace() {
    if (!panelRootEl || typeof panelRootEl.querySelectorAll !== 'function') return;
    const t = COPY[getLanguage()] || COPY.en;
    const ghInputs = panelRootEl.querySelectorAll('[data-ah-github-url]');
    for (let i = 0; i < ghInputs.length; i += 1) {
      if (ghInputs[i] && 'disabled' in ghInputs[i]) ghInputs[i].disabled = githubInstallBusy;
      if (githubInputClearPending && githubRepoInput === '' && ghInputs[i] && 'value' in ghInputs[i]) {
        ghInputs[i].value = '';
      }
    }
    if (githubInputClearPending && githubRepoInput === '' && ghInputs.length > 0) {
      githubInputClearPending = false;
    }
    const ghBtns = panelRootEl.querySelectorAll('[data-ah-github-install-btn]');
    for (let i = 0; i < ghBtns.length; i += 1) {
      const btn = ghBtns[i];
      if (!btn) continue;
      if ('disabled' in btn) btn.disabled = githubInstallBusy;
      btn.textContent = githubInstallBusy ? t.githubInstalling : t.githubInstallBtn;
      if (githubInstallBusy) safeSetAttribute(btn, 'aria-busy', 'true');
      else safeRemoveAttribute(btn, 'aria-busy');
    }
    const bindCtrls = panelRootEl.querySelectorAll('[data-ah-bind-input], [data-ah-bind-save], [data-ah-bind-cancel]');
    for (let i = 0; i < bindCtrls.length; i += 1) {
      if (bindCtrls[i] && 'disabled' in bindCtrls[i]) bindCtrls[i].disabled = bindSourceBusy;
    }
    const trustedCtrls = panelRootEl.querySelectorAll('[data-ah-trusted-sources-panel] input, [data-ah-trusted-sources-panel] button, [data-ah-trusted-sources-panel] textarea');
    for (let i = 0; i < trustedCtrls.length; i += 1) {
      if (trustedCtrls[i] && 'disabled' in trustedCtrls[i]) trustedCtrls[i].disabled = trustedSourcesBusy;
    }
  }

  function ensurePanelContainers() {
    if (panelStyleEl && panelRootEl && panelStyleEl.parentNode === shadowRoot && panelRootEl.parentNode === shadowRoot) {
      return panelRootEl;
    }
    while (shadowRoot.firstChild) {
      safeRemoveChild(shadowRoot, shadowRoot.firstChild);
    }
    panelStyleEl = safeCreateElement('style');
    panelStyleEl.textContent = PANEL_CSS;
    safeAppendChild(shadowRoot, panelStyleEl);
    panelRootEl = createEl('div', 'ah-root');
    safeAddEventListener(panelRootEl, 'compositionstart', () => {
        panelImeComposing = true;
      });
      const flushIfDeferred = () => {
        if (!pendingDeferredPanelRender || panelImeComposing || disposed || !isOpen) return;
        if (getActiveEditableInPanel()) return;
        pendingDeferredPanelRender = false;
        renderPanel(true);
      };
      safeAddEventListener(panelRootEl, 'compositionend', () => {
        panelImeComposing = false;
        if (pendingDeferredPanelRender && !disposed && isOpen && !getActiveEditableInPanel()) {
          pendingDeferredPanelRender = false;
          renderPanel(true);
        }
      });
      safeAddEventListener(panelRootEl, 'compositioncancel', () => {
        panelImeComposing = false;
        flushIfDeferred();
      });
      safeAddEventListener(panelRootEl, 'focusout', () => {
        if (pendingDeferredPanelRender && !panelImeComposing && timers.setTimeout) {
          timers.setTimeout(flushIfDeferred, 0);
        }
      });
    safeAppendChild(shadowRoot, panelRootEl);
    return panelRootEl;
  }

  function appendPanelHeader(root, lang, t) {
    const header = createEl('div', 'ah-header');
    const titleWrap = createEl('div', 'ah-title-wrap');
    safeAppendChild(titleWrap, createEl('h2', 'ah-title', t.title));
    safeAppendChild(titleWrap, createEl('p', 'ah-subtitle', t.subtitle));
    safeAppendChild(header, titleWrap);

    const actions = createEl('div', 'ah-header-actions');
    const hostMeta = getOwn(lastState, 'host');
    if (hostMeta && typeof hostMeta === 'object') {
      safeAppendChild(
        actions,
        createEl('span', 'ah-meta-pill', `${t.hostLabel} v${getOwn(hostMeta, 'version') || HOST_VERSION}`)
      );
      const hostSha8 = getOwn(hostMeta, 'buildSha8');
      if (hostSha8) {
        safeAppendChild(actions, createEl('span', 'ah-meta-pill', `${t.buildLabel} ${hostSha8}`));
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
      safeSetAttribute(lBtn, 'lang', def.code);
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
  }

  function appendSummaryGrid(root, summary, bundle, bundleLabel, t) {
    const summaryGrid = createEl('div', 'ah-summary-grid');
    const desktopActiveCount = getOwn(summary, 'desktopActiveCount') || 0;
    const totalCount = getOwn(summary, 'totalCount') || 0;
    const remoteEnabledCount = getOwn(summary, 'remoteEnabledCount') || 0;
    const remoteEligibleCount = getOwn(summary, 'remoteEligibleCount') || 0;
    const bundleBuilt = _Boolean(getOwn(bundle, 'built'));
    const bundleNeedsRebuild = _Boolean(getOwn(bundle, 'needsRebuild'));
    const bundleBuildSha8 = getOwn(bundle, 'buildSha8');

    const statDesktop = createEl('div', 'ah-stat-card');
    safeAppendChild(statDesktop, createEl('div', 'ah-stat-label', t.summaryDesktop));
    const desktopRow = createEl('div', 'ah-stat-value-row');
    safeAppendChild(
      desktopRow,
      createEl('span', 'ah-stat-value ah-stat-value--ok', `${desktopActiveCount} / ${totalCount}`)
    );
    safeAppendChild(statDesktop, desktopRow);
    safeAppendChild(statDesktop, createEl('div', 'ah-stat-sub', `${t.summaryDesktopSub}: ${totalCount}`));
    safeAppendChild(summaryGrid, statDesktop);

    const statRemote = createEl('div', 'ah-stat-card');
    safeAppendChild(statRemote, createEl('div', 'ah-stat-label', t.summaryRemote));
    const remoteRow = createEl('div', 'ah-stat-value-row');
    safeAppendChild(
      remoteRow,
      createEl('span', 'ah-stat-value', `${remoteEnabledCount} / ${remoteEligibleCount}`)
    );
    safeAppendChild(statRemote, remoteRow);
    safeAppendChild(statRemote, createEl('div', 'ah-stat-sub', `${t.summaryRemoteSub}: ${remoteEligibleCount}`));
    safeAppendChild(summaryGrid, statRemote);

    const statBundle = createEl('div', 'ah-stat-card');
    safeAppendChild(statBundle, createEl('div', 'ah-stat-label', t.summaryBundle));
    const bundleRow = createEl('div', 'ah-stat-value-row');
    const bundleValueClass = !bundleBuilt || bundleNeedsRebuild ? 'ah-stat-value ah-stat-value--warn' : 'ah-stat-value ah-stat-value--ok';
    safeAppendChild(bundleRow, createEl('span', bundleValueClass, bundleLabel));
    safeAppendChild(statBundle, bundleRow);
    safeAppendChild(
      statBundle,
      createEl('div', 'ah-stat-sub', bundleBuildSha8 ? `SHA ${bundleBuildSha8}` : 'remote-dist')
    );
    safeAppendChild(summaryGrid, statBundle);

    safeAppendChild(root, summaryGrid);
  }

  function appendSettingsPageButtons(actionRow, addon, pluginPages, renderedPageKeys, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    for (let j = 0; j < pluginPages.length; j += 1) {
      if (!_ObjectHasOwn(pluginPages, j)) continue;
      const page = pluginPages[j];
      const pageId = getOwn(page, 'id');
      const pageTitle = getOwn(page, 'title');
      const pageKey = `${addonPluginId}:${pageId}`;
      setNestedMap(renderedPageKeys, addonPluginId, pageId, true);
      const btnLabel = pluginPages.length === 1 ? t.openSettings : pageTitle;
      const openBtn = createEl('button', 'ah-btn ah-btn-primary', btnLabel);
      safeSetAttribute(openBtn, 'type', 'button');
      safeSetAttribute(openBtn, 'title', pageTitle);
      safeSetAttribute(openBtn, 'aria-label', pageTitle);
      safeSetAttribute(openBtn, 'data-ah-settings-page', pageKey);
      onTrusted(openBtn, 'click', () => {
        settingsPageCoordinator.openSettingsPage(addonPluginId, pageId);
      });
      safeAppendChild(actionRow, openBtn);
    }
  }

  function appendAddonUpdateOrBindButton(actionRow, addon, canUpdateAddon, canBindSource, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    if (canUpdateAddon) {
      const isUpdating = _SetHas(pendingPluginUpdateIds, addonPluginId);
      const updBtn = createEl(
        'button',
        'ah-btn ah-btn-primary',
        isUpdating ? t.updatingAddonBtn : `v${getOwn(addon, 'latestVersion')} ${t.updateAddonBtn}`
      );
      safeSetAttribute(updBtn, 'type', 'button');
      safeSetAttribute(updBtn, 'data-ah-update-plugin', addonPluginId);
      updBtn.disabled = isUpdating;
      onTrusted(updBtn, 'click', () => {
        void handleApplyPluginUpdate(addon, t);
      });
      safeAppendChild(actionRow, updBtn);
      return;
    }
    if (!canBindSource) return;
    const bindBtn = createEl('button', 'ah-btn', t.bindSourceBtn);
    safeSetAttribute(bindBtn, 'type', 'button');
    safeSetAttribute(bindBtn, 'data-ah-bind-source', addonPluginId);
    onTrusted(bindBtn, 'click', () => {
      bindSourcePluginId = bindSourcePluginId === addonPluginId ? null : addonPluginId;
      bindSourceInput = '';
      renderPanel();
    });
    safeAppendChild(actionRow, bindBtn);
  }

  function appendAddonTrustButton(actionRow, addon, canApprove, canRevoke, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    const isTrustPending = _SetHas(pendingTrustIds, addonPluginId);
    if (canApprove) {
      const appBtn = createEl('button', 'ah-btn ah-btn-warn', isTrustPending ? t.approvingTrust : t.approveTrust);
      safeSetAttribute(appBtn, 'type', 'button');
      safeSetAttribute(appBtn, 'data-ah-approve-trust', addonPluginId);
      appBtn.disabled = isTrustPending;
      onTrusted(appBtn, 'click', () => {
        confirmTrustPluginId = confirmTrustPluginId === addonPluginId ? null : addonPluginId;
        confirmRevokePluginId = null;
        renderPanel();
      });
      safeAppendChild(actionRow, appBtn);
      return;
    }
    if (!canRevoke) return;
    const revBtn = createEl('button', 'ah-btn', isTrustPending ? t.revokingTrust : t.revokeTrust);
    safeSetAttribute(revBtn, 'type', 'button');
    safeSetAttribute(revBtn, 'data-ah-revoke-trust', addonPluginId);
    revBtn.disabled = isTrustPending;
    onTrusted(revBtn, 'click', () => {
      confirmRevokePluginId = confirmRevokePluginId === addonPluginId ? null : addonPluginId;
      confirmTrustPluginId = null;
      renderPanel();
    });
    safeAppendChild(actionRow, revBtn);
  }

  function buildAddonActionRow(addon, pluginPages, renderedPageKeys, t) {
    const trustLevel = getOwn(addon, 'trustLevel');
    const trustApproved = getOwn(addon, 'trustApproved');
    const canUpdateAddon =
      _Boolean(getOwn(addon, 'updateAvailable') && getOwn(addon, 'updateTrustedSource')) &&
      typeof hostBridge?.applyPluginUpdate === 'function';
    const canBindSource = !getOwn(addon, 'updateSource') && typeof hostBridge?.bindPluginUpdateSource === 'function';
    const canApprove =
      trustLevel === TRUST_LEVELS.TRUSTED &&
      trustApproved === false &&
      typeof hostBridge?.approveAddonTrust === 'function';
    const canRevoke =
      trustLevel === TRUST_LEVELS.TRUSTED &&
      trustApproved === true &&
      typeof hostBridge?.revokeAddonTrust === 'function';
    const hasSettingsBtns =
      pluginPages.length > 0 && _Boolean(settingsPageCoordinator?.openSettingsPage);
    if (!hasSettingsBtns && !canUpdateAddon && !canBindSource && !canApprove && !canRevoke) {
      return null;
    }
    const actionRow = createEl('div', 'ah-addon-actions');
    if (hasSettingsBtns) appendSettingsPageButtons(actionRow, addon, pluginPages, renderedPageKeys, t);
    appendAddonUpdateOrBindButton(actionRow, addon, canUpdateAddon, canBindSource, t);
    appendAddonTrustButton(actionRow, addon, canApprove, canRevoke, t);
    return actionRow;
  }

  function buildAddonBadgeRow(addon, t) {
    const badges = createEl('div', 'ah-badge-row');
    safeAppendChild(badges, buildDesktopStatusBadge(addon, t, createBadge, safeSetAttribute));
    const trustLevel = getOwn(addon, 'trustLevel');
    const trustApproved = getOwn(addon, 'trustApproved');
    if (trustLevel === TRUST_LEVELS.TRUSTED) {
      safeAppendChild(
        badges,
        createBadge(trustApproved ? t.trustApproved : t.trustUnapproved, trustApproved ? 'neutral' : 'warn')
      );
    } else {
      safeAppendChild(badges, createBadge(t.trustRestricted, 'neutral'));
    }
    const rawCaps = getOwn(addon, 'capabilities');
    const caps = _ArrayIsArray(rawCaps) ? rawCaps : [];
    if (_ArrayIncludes(caps, CAPABILITIES.RENDERER)) safeAppendChild(badges, createBadge(t.capRenderer, 'neutral'));
    if (_ArrayIncludes(caps, CAPABILITIES.MAIN_HOOK)) safeAppendChild(badges, createBadge(t.capMainHook, 'neutral'));
    if (getOwn(addon, 'hasSettingsBridge')) safeAppendChild(badges, createBadge(t.capSettings, 'neutral'));
    if (getOwn(addon, 'hasConfigBridge')) safeAppendChild(badges, createBadge(t.capConfig, 'neutral'));
    const updateSource = getOwn(addon, 'updateSource');
    if (updateSource) {
      safeAppendChild(badges, createBadge(`${t.boundSourcePrefix}: ${updateSource}`, 'neutral'));
    }
    const latestVersion = getOwn(addon, 'latestVersion');
    if (getOwn(addon, 'updateAvailable') && latestVersion) {
      safeAppendChild(badges, createBadge(`${t.hostUpdateAvailLabel} v${latestVersion}`, 'ok', true));
    }
    return badges;
  }

  function buildAddonRemoteControl(addon, pluginPages, renderedPageKeys, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    const addonDisplayName = getOwn(addon, 'displayName');
    const remoteEnabled = _Boolean(getOwn(addon, 'remoteEnabled'));
    const remoteToggleable = _Boolean(getOwn(addon, 'remoteToggleable'));
    const remoteBlockedReason = getOwn(addon, 'remoteBlockedReason');

    const ctrl = createEl('div', 'ah-addon-control');
    const actionRow = buildAddonActionRow(addon, pluginPages, renderedPageKeys, t);
    if (actionRow) safeAppendChild(ctrl, actionRow);

    const toggleRow = createEl('div', 'ah-toggle-row');
    safeAppendChild(toggleRow, createEl('span', 'ah-toggle-label', t.remoteToggleLabel));

    const isPending = _SetHas(pendingToggleIds, addonPluginId);
    const switchBtn = createEl('button', 'ah-switch');
    safeSetAttribute(switchBtn, 'type', 'button');
    safeSetAttribute(switchBtn, 'role', 'switch');
    safeSetAttribute(switchBtn, 'aria-label', `${addonDisplayName || addonPluginId} ${t.remoteToggleLabel}`);
    safeSetAttribute(switchBtn, 'aria-checked', remoteEnabled ? 'true' : 'false');
    safeSetAttribute(switchBtn, 'data-remote-toggle', addonPluginId);
    if (isPending) safeSetAttribute(switchBtn, 'aria-busy', 'true');
    switchBtn.disabled = !remoteToggleable || isPending;
    safeAppendChild(switchBtn, createEl('span', 'ah-switch-thumb'));

    if (remoteToggleable) {
      onTrusted(switchBtn, 'click', () => {
        void handleToggleRemote(addon, !remoteEnabled, t);
      });
    }
    safeAppendChild(toggleRow, switchBtn);
    safeAppendChild(ctrl, toggleRow);

    let hintText;
    if (!remoteToggleable) {
      hintText = resolveRemoteReasonLabel(remoteBlockedReason, t);
    } else if (remoteEnabled) {
      hintText = t.remoteToggleOn;
    } else {
      hintText = t.remoteToggleOff;
    }
    safeAppendChild(ctrl, createEl('div', 'ah-toggle-hint', hintText));
    return ctrl;
  }

  function buildAddonCard(addon, pagesByPlugin, renderedPageKeys, t) {
    const addonPluginId = getOwn(addon, 'pluginId');
    const addonDisplayName = getOwn(addon, 'displayName');
    const addonVersion = getOwn(addon, 'version');
    const trustLevel = getOwn(addon, 'trustLevel');
    const trustApproved = getOwn(addon, 'trustApproved');

    const card = createEl('div', 'ah-addon-card');
    safeSetAttribute(card, 'data-plugin-id', addonPluginId);

    const main = createEl('div', 'ah-addon-main');
    const top = createEl('div', 'ah-addon-top');
    safeAppendChild(top, createEl('span', 'ah-addon-name', addonDisplayName || addonPluginId));
    safeAppendChild(top, createEl('span', 'ah-addon-ver', `v${addonVersion || '0.0.0'}`));
    if (addonDisplayName && addonDisplayName !== addonPluginId) {
      safeSetAttribute(top, 'data-has-id', '1');
      safeAppendChild(top, createEl('span', 'ah-addon-id', addonPluginId));
    }
    safeAppendChild(main, top);
    safeAppendChild(main, buildAddonBadgeRow(addon, t));
    safeAppendChild(card, main);

    const pluginPages = _MapGet(pagesByPlugin, addonPluginId) || [];
    safeAppendChild(card, buildAddonRemoteControl(addon, pluginPages, renderedPageKeys, t));

    if (bindSourcePluginId === addonPluginId) {
      safeAppendChild(card, buildBindSourceStrip(addon, t));
    }
    if (trustLevel === TRUST_LEVELS.TRUSTED && trustApproved === false && confirmTrustPluginId === addonPluginId) {
      safeAppendChild(card, buildTrustReviewStrip(addon, t));
    } else if (trustLevel === TRUST_LEVELS.TRUSTED && trustApproved === true && confirmRevokePluginId === addonPluginId) {
      safeAppendChild(card, buildRevokeReviewStrip(addon, t));
    }
    return card;
  }

  function groupSettingsPagesByPlugin(registeredPages) {
    const pagesByPlugin = new _Map();
    for (let p = 0; p < registeredPages.length; p += 1) {
      if (!_ObjectHasOwn(registeredPages, p)) continue;
      const pg = registeredPages[p];
      const pgPluginId = getOwn(pg, 'pluginId');
      if (!pg || !pgPluginId) continue;
      let bucket = _MapGet(pagesByPlugin, pgPluginId);
      if (!bucket) {
        bucket = [];
        _MapSet(pagesByPlugin, pgPluginId, bucket);
      }
      pushSafeOwn(bucket, pg);
    }
    return pagesByPlugin;
  }

  function appendExtraPluginPagesBar(root, registeredPages, renderedPageKeys, t) {
    const extraPages = _ArrayFilter(
      registeredPages,
      (pg) => pg && !hasNestedMap(renderedPageKeys, getOwn(pg, 'pluginId'), getOwn(pg, 'id'))
    );
    if (extraPages.length === 0 || !settingsPageCoordinator || typeof settingsPageCoordinator.openSettingsPage !== 'function') {
      return;
    }
    safeAppendChild(root, createEl('h3', 'ah-section-title', t.sectionPluginPages));
    const extraBar = createEl('div', 'ah-plugin-pages-bar');
    for (let e = 0; e < extraPages.length; e += 1) {
      const pg = extraPages[e];
      const pgPluginId = getOwn(pg, 'pluginId');
      const pgId = getOwn(pg, 'id');
      const pgTitle = getOwn(pg, 'title');
      const pageKey = `${pgPluginId}:${pgId}`;
      const btn = createEl('button', 'ah-btn ah-btn-primary', pgTitle);
      safeSetAttribute(btn, 'type', 'button');
      safeSetAttribute(btn, 'data-ah-settings-page', pageKey);
      onTrusted(btn, 'click', () => {
        settingsPageCoordinator.openSettingsPage(pgPluginId, pgId);
      });
      safeAppendChild(extraBar, btn);
    }
    safeAppendChild(root, extraBar);
  }

  function appendAddonsSection(root, registeredPages, t) {
    const pagesByPlugin = groupSettingsPagesByPlugin(registeredPages);
    const renderedPageKeys = new _Map();

    safeAppendChild(root, createEl('h3', 'ah-section-title', t.sectionAddons));
    const rawAddons = getOwn(lastState, 'addons');
    const addons = _ArrayIsArray(rawAddons) ? rawAddons : [];
    if (addons.length === 0) {
      const empty = createEl('div', 'ah-empty');
      safeAppendChild(empty, createEl('div', 'ah-empty-title', t.emptyTitle));
      safeAppendChild(empty, createEl('div', 'ah-empty-body', t.emptyBody));
      safeAppendChild(root, empty);
    } else {
      const list = createEl('div', 'ah-addon-list');
      for (let i = 0; i < addons.length; i += 1) {
        if (!_ObjectHasOwn(addons, i)) continue;
        safeAppendChild(list, buildAddonCard(addons[i], pagesByPlugin, renderedPageKeys, t));
      }
      safeAppendChild(root, list);
    }
    appendExtraPluginPagesBar(root, registeredPages, renderedPageKeys, t);
  }

  function ensureBridgeDraft() {
    if (!bridgeDraft) {
      const rb = getOwn(lastState, 'remoteBridge');
      bridgeDraft = {
        port: _String(getOwn(rb, 'port') || 19384),
        bindHost: getOwn(rb, 'bindHost') || '127.0.0.1',
        publicUrl: getOwn(rb, 'publicUrl') || '',
      };
    }
    return bridgeDraft;
  }

  function buildRemoteBridgeFormGrid(t) {
    ensureBridgeDraft();
    const formGrid = createEl('div', 'ah-bridge-grid');
    const portField = createEl('div', 'ah-field');
    const portLabel = createEl('label', 'ah-field-label', t.bridgePortLabel);
    safeSetAttribute(portLabel, 'for', 'ah-bridge-port-input');
    safeAppendChild(portField, portLabel);
    const portInput = createEl('input', 'ah-input');
    safeSetAttribute(portInput, 'id', 'ah-bridge-port-input');
    safeSetAttribute(portInput, 'type', 'number');
    safeSetAttribute(portInput, 'min', '1024');
    safeSetAttribute(portInput, 'max', '65535');
    safeSetAttribute(portInput, 'data-ah-bridge-port', '1');
    portInput.disabled = bridgeBusy;
    portInput.value = bridgeDraft.port;
    let portErrEl = null;
    if (bridgePortError) {
      safeSetAttribute(portInput, 'aria-invalid', 'true');
      safeSetAttribute(portInput, 'aria-describedby', 'ah-bridge-port-error');
    }
    onTrusted(portInput, 'input', () => {
      const draft = ensureBridgeDraft();
      draft.port = _StringTrim(_String(portInput.value || ''));
      bridgeDraftDirty = true;
      const parsed = _Number(draft.port);
      if (_NumberIsInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
        const prevPortErr = bridgePortError;
        bridgePortError = null;
        safeRemoveAttribute(portInput, 'aria-invalid');
        safeRemoveAttribute(portInput, 'aria-describedby');
        if (portErrEl && portErrEl.parentNode) {
          try {
            safeRemoveChild(portErrEl.parentNode, portErrEl);
          } catch (rmErr) {
            reportSafeWarn('host-settings-ui:removePortErr', rmErr);
          }
          portErrEl = null;
        }
        if (prevPortErr && lastError === prevPortErr) {
          lastError = null;
          updateStatusBannerInPlace();
        }
      }
    });
    safeAppendChild(portField, portInput);
    if (bridgePortError) {
      portErrEl = createEl('span', 'ah-field-error', bridgePortError);
      safeSetAttribute(portErrEl, 'id', 'ah-bridge-port-error');
      safeSetAttribute(portErrEl, 'role', 'alert');
      safeAppendChild(portField, portErrEl);
    }
    safeAppendChild(formGrid, portField);

    const bindField = createEl('label', 'ah-field');
    safeAppendChild(bindField, createEl('span', 'ah-field-label', t.bridgeBindLabel));
    const bindSelect = createEl('select', 'ah-select');
    safeSetAttribute(bindSelect, 'data-ah-bridge-bind', '1');
    bindSelect.disabled = bridgeBusy;
    const optLocal = createEl('option', null, t.bridgeBindLocal);
    optLocal.value = '127.0.0.1';
    const optAll = createEl('option', null, t.bridgeBindAll);
    optAll.value = '0.0.0.0';
    safeAppendChild(bindSelect, optLocal);
    safeAppendChild(bindSelect, optAll);
    bindSelect.value = bridgeDraft.bindHost === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
    onTrusted(bindSelect, 'change', () => {
      const draft = ensureBridgeDraft();
      draft.bindHost = bindSelect.value === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
      bridgeDraftDirty = true;
    });
    safeAppendChild(bindField, bindSelect);
    safeAppendChild(formGrid, bindField);

    const pubField = createEl('label', 'ah-field ah-field--full');
    safeAppendChild(pubField, createEl('span', 'ah-field-label', t.bridgePublicUrlLabel));
    const pubInput = createEl('input', 'ah-input');
    safeSetAttribute(pubInput, 'type', 'url');
    safeSetAttribute(pubInput, 'placeholder', t.bridgePublicUrlPlaceholder);
    safeSetAttribute(pubInput, 'data-ah-bridge-public-url', '1');
    safeSetAttribute(pubInput, 'spellcheck', 'false');
    pubInput.disabled = bridgeBusy;
    pubInput.value = bridgeDraft.publicUrl;
    onTrusted(pubInput, 'input', () => {
      const draft = ensureBridgeDraft();
      draft.publicUrl = _StringTrim(_String(pubInput.value || ''));
      bridgeDraftDirty = true;
    });
    safeAppendChild(pubField, pubInput);
    safeAppendChild(formGrid, pubField);
    return formGrid;
  }

  function buildBridgeConfigPayload(enabled, t) {
    const draft = ensureBridgeDraft();
    const rawPortStr = _StringTrim(_String(draft.port || ''));
    const nextPort = rawPortStr ? _Number(rawPortStr) : _Number.NaN;
    if (!_NumberIsInteger(nextPort) || nextPort < 1024 || nextPort > 65535) {
      bridgePortError = (t && t.bridgePortInvalid) || 'Port must be an integer between 1024 and 65535.';
      lastError = bridgePortError;
      renderPanel(true);
      return null;
    }
    bridgePortError = null;
    const out = _ObjectCreate(null);
    defineSafeDataProp(out, 'enabled', _Boolean(enabled));
    defineSafeDataProp(out, 'bindHost', draft.bindHost);
    defineSafeDataProp(out, 'port', nextPort);
    defineSafeDataProp(out, 'publicUrl', draft.publicUrl);
    return out;
  }

  function buildRemoteBridgeActionsRow(rb, t) {
    const rbEnabled = _Boolean(getOwn(rb, 'enabled'));
    const bridgeActions = createEl('div', 'ah-delivery-row');
    const saveBridgeBtn = createEl('button', 'ah-btn ah-btn-primary', bridgeBusy ? t.bridgeSaving : t.bridgeSave);
    safeSetAttribute(saveBridgeBtn, 'type', 'button');
    safeSetAttribute(saveBridgeBtn, 'data-ah-bridge-save', '1');
    saveBridgeBtn.disabled = bridgeBusy || typeof hostBridge.configureRemoteBridge !== 'function';
    onTrusted(saveBridgeBtn, 'click', () => {
      const payload = buildBridgeConfigPayload(rbEnabled, t);
      if (payload) void handleConfigureBridge(payload, t);
    });
    safeAppendChild(bridgeActions, saveBridgeBtn);

    if (getOwn(rb, 'hasPairingCode') === true && typeof hostBridge.copyRemotePairingCode === 'function') {
      const copyPairBtn = createEl('button', 'ah-btn ah-btn-primary', t.bridgeCopyPairing);
      safeSetAttribute(copyPairBtn, 'type', 'button');
      safeSetAttribute(copyPairBtn, 'data-ah-bridge-copy-pairing', '1');
      onTrusted(copyPairBtn, 'click', () => {
        void handleCopyBridgeSecret(copyPairBtn, 'copyRemotePairingCode', t);
      });
      safeAppendChild(bridgeActions, copyPairBtn);
    }
    if (getOwn(rb, 'hasBundleUpdateUrl') === true && typeof hostBridge.copyRemoteBundleUpdateUrl === 'function') {
      const copyBundleUrlBtn = createEl('button', 'ah-btn ah-btn-primary', t.bridgeCopyBundleUrl);
      safeSetAttribute(copyBundleUrlBtn, 'type', 'button');
      safeSetAttribute(copyBundleUrlBtn, 'data-ah-bridge-copy-bundle-url', '1');
      onTrusted(copyBundleUrlBtn, 'click', () => {
        void handleCopyBridgeSecret(copyBundleUrlBtn, 'copyRemoteBundleUpdateUrl', t);
      });
      safeAppendChild(bridgeActions, copyBundleUrlBtn);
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
    return bridgeActions;
  }

  function appendRemoteBridgeCard(root, rb, t) {
    const rbPort = getOwn(rb, 'port');
    const rbListeningPort = getOwn(rb, 'listeningPort');
    const rbBindHost = getOwn(rb, 'bindHost');
    const rbPublicUrl = getOwn(rb, 'publicUrl');
    const rbRunning = _Boolean(getOwn(rb, 'running'));
    const rbEnabled = _Boolean(getOwn(rb, 'enabled'));
    const rbError = getOwn(rb, 'error');
    const rbConnectUrl = getOwn(rb, 'connectUrl');
    const rbTokenHint = getOwn(rb, 'tokenHint');
    const rbHasBundleUpdateUrl = getOwn(rb, 'hasBundleUpdateUrl') === true;

    if (!bridgeDraft) {
      bridgeDraft = {
        port: _String(rbPort || 19384),
        bindHost: rbBindHost || '127.0.0.1',
        publicUrl: rbPublicUrl || '',
      };
    }
    const bridgeCard = createEl('div', 'ah-sync-card');
    safeSetAttribute(bridgeCard, 'data-ah-section', 'remote-bridge');
    const bridgeHead = createEl('div', 'ah-sync-head');
    safeAppendChild(bridgeHead, createEl('h3', 'ah-sync-title', t.bridgeTitle));

    const bridgeHeadRight = createEl('div', 'ah-toggle-row');
    const statusText = rbRunning
      ? `${t.bridgeStatusRunning} · :${rbListeningPort || rbPort}`
      : t.bridgeStatusStopped;
    safeAppendChild(bridgeHeadRight, createBadge(statusText, rbRunning ? 'ok' : 'neutral', true));

    const bridgeSwitch = createEl('button', 'ah-switch');
    safeSetAttribute(bridgeSwitch, 'type', 'button');
    safeSetAttribute(bridgeSwitch, 'role', 'switch');
    safeSetAttribute(bridgeSwitch, 'aria-label', t.bridgeToggleLabel);
    safeSetAttribute(bridgeSwitch, 'aria-checked', rbEnabled ? 'true' : 'false');
    safeSetAttribute(bridgeSwitch, 'data-ah-bridge-toggle', '1');
    bridgeSwitch.disabled = bridgeBusy || typeof hostBridge.configureRemoteBridge !== 'function';
    safeAppendChild(bridgeSwitch, createEl('span', 'ah-switch-thumb'));
    onTrusted(bridgeSwitch, 'click', () => {
      const payload = buildBridgeConfigPayload(!rbEnabled, t);
      if (payload) void handleConfigureBridge(payload, t);
    });
    safeAppendChild(bridgeHeadRight, bridgeSwitch);
    safeAppendChild(bridgeHead, bridgeHeadRight);
    safeAppendChild(bridgeCard, bridgeHead);

    safeAppendChild(bridgeCard, createEl('p', 'ah-sync-desc', t.bridgeDesc));
    if (rbError) {
      const bErr = createEl('div', 'ah-banner ah-banner--error', formatSafeBridgeError(rbError, t));
      safeSetAttribute(bErr, 'role', 'alert');
      safeAppendChild(bridgeCard, bErr);
    }

    safeAppendChild(bridgeCard, buildRemoteBridgeFormGrid(t));
    safeAppendChild(bridgeCard, buildRemoteBridgeActionsRow(rb, t));

    if (rbConnectUrl) {
      const maskedHint = `${t.bridgePairingLabel}: ${rbConnectUrl}${rbTokenHint ? ` · token ${rbTokenHint}` : ''}`;
      safeAppendChild(bridgeCard, createEl('p', 'ah-install-guide', maskedHint));
    }
    if (rbHasBundleUpdateUrl) {
      safeAppendChild(bridgeCard, createEl('p', 'ah-install-guide', t.bridgeBundleHint));
    }
    safeAppendChild(root, bridgeCard);
  }

  function resolveBundleSyncCopy(bundle, t) {
    if (!getOwn(bundle, 'built')) return { title: t.syncTitleNotBuilt, desc: t.syncDescNotBuilt };
    if (getOwn(bundle, 'needsRebuild')) return { title: t.syncTitleNeedsRebuild, desc: t.syncDescNeedsRebuild };
    return { title: t.syncTitleUpToDate, desc: t.syncDescUpToDate };
  }

  function buildRebuildButton(needsAttention, canRebuildInApp, rebuildUnavailableHint, t) {
    const rebuildBtn = createEl(
      'button',
      canRebuildInApp && needsAttention ? 'ah-btn ah-btn-primary' : 'ah-btn',
      rebuildBusy ? t.rebuilding : t.rebuildNow
    );
    safeSetAttribute(rebuildBtn, 'type', 'button');
    safeSetAttribute(rebuildBtn, 'data-ah-action', 'rebuild-bundle');
    if (!canRebuildInApp) {
      safeSetAttribute(rebuildBtn, 'data-ah-rebuild-unavailable', 'true');
      safeSetAttribute(rebuildBtn, 'aria-disabled', 'true');
      safeSetAttribute(rebuildBtn, 'title', rebuildUnavailableHint);
    }
    rebuildBtn.disabled = rebuildBusy || !canRebuildInApp;
    onTrusted(rebuildBtn, 'click', () => {
      if (canRebuildInApp) void handleRebuildBundle(t);
    });
    return rebuildBtn;
  }

  function buildBundleCommandRow(bundle, needsAttention, hasRebuildBridge, canRebuildInApp, rebuildUnavailableHint, t) {
    const cmdRow = createEl('div', 'ah-cmd-row');
    const buildCmd = getOwn(bundle, 'buildCommand') || 'addon-host --build-remote';
    safeAppendChild(cmdRow, createEl('code', 'ah-cmd-code', buildCmd));
    if (hasRebuildBridge) {
      safeAppendChild(cmdRow, buildRebuildButton(needsAttention, canRebuildInApp, rebuildUnavailableHint, t));
    }
    const copyCmdBtn = createEl('button', needsAttention && !canRebuildInApp ? 'ah-btn ah-btn-primary' : 'ah-btn', t.copyCommand);
    safeSetAttribute(copyCmdBtn, 'type', 'button');
    safeSetAttribute(copyCmdBtn, 'data-ah-action', 'copy-command');
    onTrusted(copyCmdBtn, 'click', () => {
      void copyText(buildCmd, copyCmdBtn, t);
    });
    safeAppendChild(cmdRow, copyCmdBtn);
    return cmdRow;
  }

  /**
   * @param {any} bundle
   * @param {boolean} needsAttention
   * @param {{ canCopyUserscript?: boolean, canCopyServeCommand?: boolean, canCopyExtension?: boolean }} flags
   * @param {any} t
   */
  function buildBundleDeliveryRow(bundle, needsAttention, flags, t) {
    const deliveryRow = createEl('div', 'ah-delivery-row');
    const userscriptPath = getOwn(bundle, 'userscriptPath');
    const serveCommand = getOwn(bundle, 'serveCommand');
    const extensionDir = getOwn(bundle, 'extensionDir');
    if (flags.canCopyUserscript) {
      const copyUserBtn = createEl('button', !needsAttention ? 'ah-btn ah-btn-primary' : 'ah-btn', t.copyUserscriptPath);
      safeSetAttribute(copyUserBtn, 'type', 'button');
      safeSetAttribute(copyUserBtn, 'data-ah-action', 'copy-userscript-path');
      onTrusted(copyUserBtn, 'click', () => {
        void copyText(userscriptPath, copyUserBtn, t);
      });
      safeAppendChild(deliveryRow, copyUserBtn);
    }
    if (flags.canCopyServeCommand) {
      const copyServeBtn = createEl('button', 'ah-btn', t.copyServeCommand);
      safeSetAttribute(copyServeBtn, 'type', 'button');
      safeSetAttribute(copyServeBtn, 'data-ah-action', 'copy-serve-command');
      onTrusted(copyServeBtn, 'click', () => {
        void copyText(serveCommand, copyServeBtn, t);
      });
      safeAppendChild(deliveryRow, copyServeBtn);
    }
    if (flags.canCopyExtension) {
      const copyExtBtn = createEl(
        'button',
        !needsAttention && !flags.canCopyUserscript ? 'ah-btn ah-btn-primary' : 'ah-btn',
        t.copyExtensionPath
      );
      safeSetAttribute(copyExtBtn, 'type', 'button');
      safeSetAttribute(copyExtBtn, 'data-ah-action', 'copy-extension-path');
      onTrusted(copyExtBtn, 'click', () => {
        void copyText(extensionDir, copyExtBtn, t);
      });
      safeAppendChild(deliveryRow, copyExtBtn);
    }
    return deliveryRow;
  }

  function appendBundleSyncCard(root, bundle, bundleLabel, t) {
    const bundleBuilt = _Boolean(getOwn(bundle, 'built'));
    const bundleNeedsRebuild = _Boolean(getOwn(bundle, 'needsRebuild'));
    const needsAttention = !bundleBuilt || bundleNeedsRebuild;
    const syncCard = createEl('div', needsAttention ? 'ah-sync-card ah-sync-card--warn' : 'ah-sync-card');
    const syncHead = createEl('div', 'ah-sync-head');
    const syncCopy = resolveBundleSyncCopy(bundle, t);
    safeAppendChild(syncHead, createEl('h3', 'ah-sync-title', syncCopy.title));
    safeAppendChild(syncHead, createBadge(bundleLabel, needsAttention ? 'warn' : 'ok', true));
    safeAppendChild(syncCard, syncHead);
    safeAppendChild(syncCard, createEl('p', 'ah-sync-desc', syncCopy.desc));

    const hasRebuildBridge = typeof hostBridge?.rebuildRemoteBundle === 'function';
    const canRebuildInApp = hasRebuildBridge && getOwn(bundle, 'canRebuildInApp') !== false;
    const rebuildUnavailableHint =
      getOwn(bundle, 'cliMetaError') === 'ERR_HOST_CLI_ENTRY_MISSING'
        ? t.rebuildUnavailableCliMissing
        : t.rebuildUnavailableGeneric;
    safeAppendChild(syncCard, buildBundleCommandRow(bundle, needsAttention, hasRebuildBridge, canRebuildInApp, rebuildUnavailableHint, t));

    if (hasRebuildBridge && !canRebuildInApp) {
      const hintEl = createEl('p', 'ah-install-guide ah-install-guide--warn', rebuildUnavailableHint);
      safeSetAttribute(hintEl, 'role', 'status');
      safeSetAttribute(hintEl, 'data-ah-rebuild-unavailable-hint', '1');
      safeAppendChild(syncCard, hintEl);
    }

    const extensionDir = getOwn(bundle, 'extensionDir');
    const userscriptPath = getOwn(bundle, 'userscriptPath');
    const serveCommand = getOwn(bundle, 'serveCommand');
    const flags = _ObjectCreate(null);
    defineSafeDataProp(flags, 'canCopyExtension', _Boolean(bundleBuilt && getOwn(bundle, 'hasExtension') && typeof extensionDir === 'string' && extensionDir.length > 0));
    defineSafeDataProp(flags, 'canCopyUserscript', _Boolean(bundleBuilt && getOwn(bundle, 'hasUserscript') && typeof userscriptPath === 'string' && userscriptPath.length > 0));
    defineSafeDataProp(flags, 'canCopyServeCommand', _Boolean(flags.canCopyUserscript && typeof serveCommand === 'string' && serveCommand.length > 0));

    if (flags.canCopyUserscript || flags.canCopyServeCommand || flags.canCopyExtension) {
      safeAppendChild(syncCard, buildBundleDeliveryRow(bundle, needsAttention, flags, t));
    }
    if (flags.canCopyUserscript) {
      safeAppendChild(syncCard, createEl('p', 'ah-install-guide', t.userscriptGuide));
    } else if (flags.canCopyExtension) {
      safeAppendChild(syncCard, createEl('p', 'ah-install-guide', t.extensionGuide));
    }
    safeAppendChild(root, syncCard);
  }

  function resolvePanelAnchorContainer(scrollSnap) {
    if (scrollSnap.rootTop > 0) return panelRootEl;
    if (scrollSnap.ancestors.length > 0 && scrollSnap.ancestors[0].top > 0) return scrollSnap.ancestors[0].el;
    return null;
  }

  function restorePanelScroll(root, scrollSnap, visibleAnchor, allowAnchor) {
    writeScrollOffset(root, 'scrollTop', scrollSnap.rootTop);
    writeScrollOffset(root, 'scrollLeft', scrollSnap.rootLeft);
    for (let i = 0; i < scrollSnap.ancestors.length; i += 1) {
      const anc = scrollSnap.ancestors[i];
      writeScrollOffset(anc.el, 'scrollTop', anc.top);
      writeScrollOffset(anc.el, 'scrollLeft', anc.left);
    }
    if (allowAnchor && visibleAnchor) {
      compensateAnchorShift(root, visibleAnchor);
    }
  }

  function updateStatusBannerInPlace() {
    if (!statusBannerSlot) return;
    while (statusBannerSlot.firstChild) {
      safeRemoveChild(statusBannerSlot, statusBannerSlot.firstChild);
    }
    if (lastError) {
      const errBanner = createEl('div', 'ah-banner ah-banner--error', lastError);
      safeSetAttribute(errBanner, 'role', 'alert');
      safeAppendChild(statusBannerSlot, errBanner);
      return;
    }
    if (flashMessage) {
      const okBanner = createEl('div', 'ah-banner ah-banner--ok', flashMessage);
      safeSetAttribute(okBanner, 'role', 'status');
      safeAppendChild(statusBannerSlot, okBanner);
    }
  }

  function appendPanelStatusBanner(root) {
    const slot = createEl('div', 'ah-banner-slot');
    statusBannerSlot = slot;
    updateStatusBannerInPlace();
    safeAppendChild(root, slot);
  }

  function resolveBundleBadgeLabel(bundle, t) {
    if (!getOwn(bundle, 'built')) return t.bundleNotBuilt;
    return getOwn(bundle, 'needsRebuild') ? t.bundleNeedsRebuild : t.bundleUpToDate;
  }

  function getPanelSectionsData() {
    const rawSummary = getOwn(lastState, 'summary');
    const summary =
      rawSummary && typeof rawSummary === 'object'
        ? rawSummary
        : makeNullProtoObj({
            totalCount: 0,
            desktopActiveCount: 0,
            remoteEligibleCount: 0,
            remoteEnabledCount: 0,
          });
    const rawBundle = getOwn(lastState, 'remoteBundle');
    const bundle =
      rawBundle && typeof rawBundle === 'object'
        ? rawBundle
        : makeNullProtoObj({
            built: false,
            needsRebuild: true,
            buildSha8: null,
            buildCommand: 'addon-host --build-remote',
          });
    const registeredPages =
      settingsPageCoordinator && typeof settingsPageCoordinator.listSettingsPages === 'function'
        ? settingsPageCoordinator.listSettingsPages()
        : [];
    const rawRb = getOwn(lastState, 'remoteBridge');
    const rb = rawRb && typeof rawRb === 'object' ? rawRb : null;
    return { summary, bundle, registeredPages, rb };
  }

  function renderPanel(forceRebuild = false) {
    if (!shadowRoot) return;
    const lang = getLanguage();
    const t = COPY[lang] || COPY.en;

    const root = ensurePanelContainers();
    const hasExistingDom = _Boolean(root.childNodes && root.childNodes.length > 0);
    if (!forceRebuild && hasExistingDom && (panelImeComposing || getActiveEditableInPanel())) {
      updateStatusBannerInPlace();
      syncBridgeDisabledInPlace();
      syncPendingActionControlsInPlace();
      pendingDeferredPanelRender = true;
      return;
    }
    pendingDeferredPanelRender = false;
    githubInputClearPending = false;

    const scrollSnap = collectScrollSnapshots();
    const anchorContainer = resolvePanelAnchorContainer(scrollSnap);
    const visibleAnchor = anchorContainer ? captureVisibleAnchor(panelRootEl, anchorContainer) : null;

    while (root.firstChild) {
      safeRemoveChild(root, root.firstChild);
    }

    appendPanelHeader(root, lang, t);
    appendPanelStatusBanner(root);

    if (!lastState) {
      safeAppendChild(root, createEl('div', 'ah-empty', isLoading ? t.loading : t.loadError));
      restorePanelScroll(root, scrollSnap, visibleAnchor, false);
      return;
    }

    const { summary, bundle, registeredPages, rb } = getPanelSectionsData();
    const bundleLabel = resolveBundleBadgeLabel(bundle, t);
    appendSummaryGrid(root, summary, bundle, bundleLabel, t);
    appendHostUpdateCard(root, t);
    appendGitHubInstallCard(root, t);
    appendAddonsSection(root, registeredPages, t);
    if (rb) appendRemoteBridgeCard(root, rb, t);
    appendBundleSyncCard(root, bundle, bundleLabel, t);
    restorePanelScroll(root, scrollSnap, visibleAnchor, true);
    if (pendingScrollToRemoteBridge) {
      focusAndScrollToRemoteBridgeSection();
    }
  }

  function refresh() {
    if (disposed || typeof hostBridge?.getHostAdminState !== 'function') {
      return makeResolvedPromise({ ok: false, reason: 'ERR_HOST_ADMIN_UNAVAILABLE' });
    }
    const lang = getLanguage();
    const t = COPY[lang] || COPY.en;
    stateSeq += 1;
    const mySeq = stateSeq;
    refreshInFlightCount += 1;
    isLoading = true;
    lastError = null;
    if (isOpen) renderPanel();
    const finish = () => {
      refreshInFlightCount = _MathMax(0, refreshInFlightCount - 1);
      isLoading = refreshInFlightCount > 0;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.getHostAdminState(),
      (res) => {
        if (mySeq === stateSeq) {
          if (getOwn(res, 'ok') === true) {
            setLastState(res);
            if (!bridgeDraftDirty) bridgeDraft = null;
          } else {
            lastError = formatErrDetail(t.loadError, resolveActionErrorReason(getOwn(res, 'reason'), t));
          }
        }
        finish();
        return res;
      },
      (err) => {
        const ownErrMsg = readOwnErrorMessage(err);
        if (mySeq === stateSeq) {
          lastError = formatErrDetail(t.loadError, resolveActionErrorReason(ownErrMsg, t));
        }
        finish();
        const rawErrMsg = ownErrMsg ? _StringTrim(_String(ownErrMsg)) : '';
        return {
          ok: false,
          reason: regexTestSafe(_SAFE_ERR_CODE_RE, rawErrMsg) ? rawErrMsg : 'ERR_HOST_ADMIN_REFRESH_FAILED',
        };
      }
    );
  }

  function closePluginPane(opts) {
    const restoreNative = getOwn(opts, 'restoreNative') !== false;
    if (!activePluginPageKey && !activePluginCloseFn && !pluginPaneHostElement) {
      if (restoreNative && !isOpen) {
        restoreNativeActiveSiblings();
        lastActiveTheme = null;
        restoreNativeContentChildren();
      }
      return false;
    }
    const closer = activePluginCloseFn;
    activePluginCloseFn = null;
    activePluginPageKey = null;
    activePluginOwnerId = null;
    activePluginPageId = null;
    updatePluginNavVisualState(null, null, null, null);
    if (pluginShadowRoot) {
      while (pluginShadowRoot.firstChild) safeRemoveChild(pluginShadowRoot, pluginShadowRoot.firstChild);
    }
    if (canvasHostElement && canvasHostElement.parentNode) {
      try {
        safeRemoveChild(canvasHostElement.parentNode, canvasHostElement);
      } catch (err) {
        reportSafeWarn('host-settings-ui:closePluginPane:canvasHost', err);
      }
    }
    if (pluginPaneHostElement && pluginPaneHostElement !== pluginShadowRoot) {
      while (pluginPaneHostElement.firstChild) {
        safeRemoveChild(pluginPaneHostElement, pluginPaneHostElement.firstChild);
      }
    }
    canvasHostElement = null;
    headerShadowRef = null;
    pluginStyleEl = null;
    inlineHeaderStyleEl = null;
    canvasStyleEl = null;
    if (pluginPaneHostElement) {
      safeRemoveAttribute(pluginPaneHostElement, 'data-addon-host-owner');
      safeRemoveAttribute(pluginPaneHostElement, 'data-addon-host-settings-page');
      safeRemoveAttribute(pluginPaneHostElement, 'data-ag-overlay-id');
      if (pluginPaneHostElement.style) {
        pluginPaneHostElement.style.display = 'none';
      }
    }
    if (typeof closer === 'function') {
      try {
        closer();
      } catch (err) {
        reportSafeWarn('host-settings-ui:closePluginPane:closer', err);
      }
    }
    if (restoreNative && !isOpen) {
      restoreNativeActiveSiblings();
      lastActiveTheme = null;
      restoreNativeContentChildren();
    }
    return true;
  }

  function canMountInline() {
    return _Boolean(!disposed && mountedContentPane && mountedContentPane.isConnected);
  }

  function mountInlinePage(pageCfg) {
    if (!canMountInline()) return null;
    const pluginMeta = getOwn(pageCfg, 'pluginMeta');
    const key = getOwn(pageCfg, 'key');
    const title = getOwn(pageCfg, 'title');
    const kind = getOwn(pageCfg, 'kind');
    const spec = getOwn(pageCfg, 'spec');
    const showLocaleSwitch = getOwn(pageCfg, 'showLocaleSwitch') !== false;
    const onClosed = getOwn(pageCfg, 'onClosed');
    const ownerPluginId = getOwn(pluginMeta, 'pluginId');
    const ownerDisplayName = getOwn(pluginMeta, 'displayName') || ownerPluginId;

    closePanel({ restoreNative: false });
    closePluginPane({ restoreNative: false });

    const isCanvas = kind === SETTINGS_PAGE_KINDS.CANVAS;
    if (isCanvas && getOwn(pluginMeta, 'trustLevel') !== TRUST_LEVELS.TRUSTED) {
      closePluginPane({ restoreNative: true });
      throw new _Error('ERR_RESTRICTED_CANVAS_FORBIDDEN');
    }

    const activeTheme = ensureNativeSuppressed();
    hideOtherContentChildren();

    if (!pluginPaneHostElement || pluginPaneHostElement.parentElement !== mountedContentPane) {
      pluginPaneHostElement = safeCreateElement('div');
      safeSetAttribute(pluginPaneHostElement, PLUGIN_PANE_ATTR, 'true');
      applyShieldAttributes(pluginPaneHostElement, extraNoTranslateAttributes, safeSetAttribute);
      pluginPaneHostElement.style.width = '100%';
      pluginPaneHostElement.style.height = '100%';
      pluginPaneHostElement.style.overflow = 'hidden';
      if (domPrims.hasNativeDom || typeof pluginPaneHostElement.attachShadow === 'function') {
        try {
          pluginShadowRoot = safeAttachShadow(pluginPaneHostElement, SHADOW_MODES.CLOSED);
        } catch (shErr) {
          reportSafeWarn('host-settings-ui:pluginPaneShadow', shErr);
          pluginPaneHostElement = null;
          pluginShadowRoot = null;
          closePluginPane({ restoreNative: true });
          throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED', { cause: shErr });
        }
        if (!pluginShadowRoot) {
          pluginPaneHostElement = null;
          closePluginPane({ restoreNative: true });
          throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
        }
      } else if (getOwn(pluginMeta, 'trustLevel') !== TRUST_LEVELS.TRUSTED) {
        pluginPaneHostElement = null;
        closePluginPane({ restoreNative: true });
        throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
      } else {
        pluginShadowRoot = pluginPaneHostElement;
      }
      safeAppendChild(mountedContentPane, pluginPaneHostElement);
    }
    const ownerPageId = getOwn(pageCfg, 'pageId');
    localInlineOverlaySeq += 1;
    const inlineOverlayId =
      overlayRegistry && typeof overlayRegistry.nextId === 'function'
        ? overlayRegistry.nextId()
        : `inline-overlay-${localInlineOverlaySeq}`;
    safeSetAttribute(pluginPaneHostElement, 'data-addon-host-owner', ownerPluginId);
    safeSetAttribute(pluginPaneHostElement, 'data-addon-host-settings-page', key);
    safeSetAttribute(pluginPaneHostElement, 'data-ag-surface-mode', INLINE_SURFACE_MODES.INLINE_SETTINGS);
    safeSetAttribute(pluginPaneHostElement, 'data-ag-overlay-id', inlineOverlayId);
    syncHostThemeAttribute();

    while (pluginShadowRoot.firstChild) {
      safeRemoveChild(pluginShadowRoot, pluginShadowRoot.firstChild);
    }

    const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(getOwn(themeAndI18n.getSnapshot(), 'mode') || THEME_MODES.DARK) : '';
    const combinedInlineCss = `${INLINE_PLUGIN_PANE_CSS}\n${tokenCss}\n${SCHEMA_UI_CSS}`;
    const styleEl = safeCreateElement('style');
    styleEl.textContent = combinedInlineCss;
    pluginStyleEl = styleEl;
    safeAppendChild(pluginShadowRoot, styleEl);

    const pageWrap = createEl('div', isCanvas ? 'ag-inline-page ag-inline-page--canvas' : 'ag-inline-page');
    const header = createEl('div', isCanvas ? 'ag-inline-header ag-inline-header--compact' : 'ag-inline-header');
    let titleEl = null;
    if (!isCanvas) {
      titleEl = createEl('h2', 'ag-inline-title', title);
      safeAppendChild(header, titleEl);
    }
    const headerActions = createEl('div', 'ag-inline-header-actions');
    const badgeText = `Addon: ${_String(ownerDisplayName)}`;
    const badge = createEl('span', 'ag-ui-attribution', badgeText);
    safeSetAttribute(badge, 'data-addon-host-attribution', '1');
    safeSetAttribute(badge, 'role', 'note');
    safeAppendChild(headerActions, badge);
    const attributionBadgeFacade = _ObjectFreeze({
      get textContent() { return badgeText; },
      get tagName() { return 'SPAN'; },
      get role() { return 'note'; },
    });

    let localeSwitch = null;
    if (showLocaleSwitch !== false && themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
      localeSwitch = createHeaderLocaleSwitch(doc, themeAndI18n);
      safeAppendChild(headerActions, localeSwitch.element);
    }
    safeAppendChild(header, headerActions);
    headerShadowRef = null;
    inlineHeaderStyleEl = null;
    canvasStyleEl = null;
    canvasHostElement = null;
    if (domPrims.hasNativeDom || typeof header.attachShadow === 'function' || isCanvas) {
      const headerHost = safeCreateElement('div');
      safeSetAttribute(headerHost, 'data-addon-host-attribution-host', '1');
      if (headerHost.style) {
        headerHost.style.position = 'relative';
        headerHost.style.zIndex = '2';
        headerHost.style.flexShrink = '0';
      }
      if (domPrims.hasNativeDom || typeof headerHost.attachShadow === 'function') {
        const requireShadow = (el, mode) => {
          const attached = safeAttachShadow(el, mode);
          if (!attached) throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
          return attached;
        };
        try {
          const headerShadow = requireShadow(headerHost, SHADOW_MODES.CLOSED);
          headerShadowRef = headerShadow;
          const hStyle = safeCreateElement('style');
          hStyle.textContent = `${combinedInlineCss}\n${INLINE_HEADER_HOST_CSS}`;
          inlineHeaderStyleEl = hStyle;
          safeAppendChild(headerShadow, hStyle);
          safeAppendChild(headerShadow, header);
          safeAppendChild(pageWrap, headerHost);
        } catch (shErr) {
          reportSafeWarn('host-settings-ui:inlineHeaderShadow', shErr);
          closePluginPane({ restoreNative: true });
          throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED', { cause: shErr });
        }
      } else if (getOwn(pluginMeta, 'trustLevel') !== TRUST_LEVELS.TRUSTED) {
        closePluginPane({ restoreNative: true });
        throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
      } else {
        safeAppendChild(pageWrap, header);
      }
    } else {
      safeAppendChild(pageWrap, header);
    }

    let bodyEl;
    let canvasShadowRef = null;
    if (isCanvas && (domPrims.hasNativeDom || typeof pageWrap.attachShadow === 'function')) {
      const slotWrap = safeCreateElement('div');
      slotWrap.className = 'ag-inline-canvas-slot-wrap';
      slotWrap.style.position = 'relative';
      slotWrap.style.zIndex = '1';
      slotWrap.style.display = 'flex';
      slotWrap.style.flexDirection = 'column';
      slotWrap.style.flex = '1 1 auto';
      slotWrap.style.minHeight = '0';
      slotWrap.style.width = '100%';
      slotWrap.style.overflow = 'hidden';
      slotWrap.style.contain = 'layout paint';
      slotWrap.style.isolation = 'isolate';
      safeAppendChild(pageWrap, slotWrap);

      const canvasHost = safeCreateElement('div');
      canvasHost.className = 'ag-inline-canvas-host';
      canvasHost.style.position = 'relative';
      canvasHost.style.display = 'flex';
      canvasHost.style.flexDirection = 'column';
      canvasHost.style.flex = '1 1 auto';
      canvasHost.style.minHeight = '0';
      canvasHost.style.width = '100%';
      canvasHost.style.overflow = 'hidden';
      canvasHost.style.contain = 'layout paint';
      safeSetAttribute(canvasHost, 'data-addon-host-canvas-host', '1');
      if (domPrims.hasNativeDom || typeof canvasHost.attachShadow === 'function') {
        const requireCanvasShadow = (el, mode) => {
          const attached = safeAttachShadow(el, mode);
          if (!attached) throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
          return attached;
        };
        let canvasShadow;
        try {
          canvasShadow = requireCanvasShadow(canvasHost, SHADOW_MODES.OPEN);
        } catch (cErr) {
          reportSafeWarn('host-settings-ui:inlineCanvasShadow', cErr);
          closePluginPane({ restoreNative: true });
          throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED', { cause: cErr });
        }
        canvasShadowRef = canvasShadow;
        canvasHostElement = canvasHost;
        const cStyle = safeCreateElement('style');
        cStyle.textContent = combinedInlineCss;
        canvasStyleEl = cStyle;
        safeAppendChild(canvasShadow, cStyle);
        bodyEl = createEl('div', 'ag-inline-body');
        safeAppendChild(canvasShadow, bodyEl);
        if (pluginPaneHostElement && pluginShadowRoot && pluginShadowRoot !== pluginPaneHostElement) {
          const canvasSlot = safeCreateElement('slot');
          safeSetAttribute(canvasSlot, 'name', 'canvas');
          safeAppendChild(slotWrap, canvasSlot);
          safeSetAttribute(canvasHost, 'slot', 'canvas');
          safeAppendChild(pluginPaneHostElement, canvasHost);
        } else {
          safeAppendChild(slotWrap, canvasHost);
        }
      } else if (getOwn(pluginMeta, 'trustLevel') !== TRUST_LEVELS.TRUSTED) {
        closePluginPane({ restoreNative: true });
        throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
      } else {
        bodyEl = createEl('div', 'ag-inline-body');
        safeAppendChild(slotWrap, bodyEl);
      }
    } else {
      bodyEl = createEl('div', 'ag-inline-body');
      safeAppendChild(pageWrap, bodyEl);
    }
    safeAppendChild(pluginShadowRoot, pageWrap);

    let closed = false;
    let schemaController = null;
    let unsubTitleLocale = null;
    const initialGetTitle = getOwn(spec, 'getTitle');
    if (titleEl && typeof initialGetTitle === 'function' && themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      try {
        unsubTitleLocale = themeAndI18n.onLocaleDidChange(() => {
          if (closed || !titleEl) return;
          try {
            const liveGetTitle = getOwn(spec, 'getTitle');
            if (typeof liveGetTitle !== 'function') return;
            const nextTitle = _ReflectApply(liveGetTitle, spec, []);
            if (typeof nextTitle === 'string' && _StringTrim(nextTitle)) {
              titleEl.textContent = _StringTrim(nextTitle);
            }
          } catch (err) {
            reportSafeWarn('host-settings-ui:inlinePage:getTitle', err);
          }
        });
      } catch (_e) {
        reportSafeWarn('host-settings-ui:inlinePage:subscribeTitleLocale', _e);
        unsubTitleLocale = null;
      }
    }

    const notifyClosedOnce = () => {
      if (closed) return;
      closed = true;
      if (overlayRegistry && typeof overlayRegistry.unregister === 'function') {
        overlayRegistry.unregister(inlineOverlayId);
      }
      if (activeInlineOverlayId === inlineOverlayId) {
        activeInlineOverlayId = null;
      }
      if (schemaController && typeof schemaController.dispose === 'function') {
        try {
          schemaController.dispose();
        } catch (err) {
          reportSafeWarn('host-settings-ui:inlinePage:disposeSchemaController', err);
        }
        schemaController = null;
      }
      if (typeof unsubTitleLocale === 'function') {
        try {
          unsubTitleLocale();
        } catch (err) {
          reportSafeWarn('host-settings-ui:inlinePage:unsubTitleLocale', err);
        }
        unsubTitleLocale = null;
      }
      if (localeSwitch && typeof localeSwitch.dispose === 'function') {
        try {
          localeSwitch.dispose();
        } catch (err) {
          reportSafeWarn('host-settings-ui:inlinePage:disposeLocaleSwitch', err);
        }
        localeSwitch = null;
      }
      if (typeof onClosed === 'function') {
        try {
          onClosed();
        } catch (err) {
          reportSafeWarn('host-settings-ui:inlinePage:onClosed', err);
        }
      }
      const specOnClose = getOwn(spec, 'onClose');
      if (typeof specOnClose === 'function') {
        try {
          _ReflectApply(specOnClose, spec, []);
        } catch (err) {
          reportSafeWarn('host-settings-ui:inlinePage:specOnClose', err);
        }
      }
    };

    const handle = _ObjectFreeze({
      overlayId: inlineOverlayId,
      kind: INLINE_SURFACE_MODES.INLINE_SETTINGS,
      surfaceMode: INLINE_SURFACE_MODES.INLINE_SETTINGS,
      element: null,
      bodyEl: isCanvas ? bodyEl : null,
      attributionBadge: attributionBadgeFacade,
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
      getState: () => (closed || !schemaController ? null : schemaController.getState()),
      getElementById: () => null,
      close() {
        if (closed) return false;
        if (activePluginCloseFn === notifyClosedOnce) {
          closePluginPane({ restoreNative: true });
        } else {
          notifyClosedOnce();
        }
        return true;
      },
    });

    activePluginPageKey = key;
    activePluginOwnerId = ownerPluginId;
    activePluginPageId = ownerPageId !== undefined ? ownerPageId : null;
    activePluginCloseFn = notifyClosedOnce;
    activeInlineOverlayId = inlineOverlayId;
    activeNativeTabLabel = null;
    const inlineBodyFocusRoot = isCanvas && canvasShadowRef ? canvasShadowRef : pluginShadowRoot || bodyEl;
    const inlineHeaderFocusRoot = headerShadowRef || pluginShadowRoot || header;
    if (overlayRegistry && typeof overlayRegistry.register === 'function') {
      overlayRegistry.register(inlineOverlayId, {
        id: inlineOverlayId,
        pluginId: ownerPluginId,
        kind: INLINE_SURFACE_MODES.INLINE_SETTINGS,
        surfaceMode: INLINE_SURFACE_MODES.INLINE_SETTINGS,
        role: 'region',
        getTitle: () => (titleEl ? _String(titleEl.textContent || '') : _String(title || '')),
        attributionText: badgeText,
        getPlacement: () => null,
        reposition: () => null,
        getLocale: () => (themeAndI18n && typeof themeAndI18n.getLocale === 'function' ? _String(themeAndI18n.getLocale() || 'en') : 'en'),
        getLocaleSwitchSnapshot: () => readLocaleSwitchSnapshot(header, themeAndI18n),
        hasCanvasBody: isCanvas,
        getNodeIds: () => collectOverlayNodeIds(bodyEl),
        getFocusedNodeId: () => findFocusedOverlayNodeId(inlineBodyFocusRoot, doc, inlineHeaderFocusRoot),
        getStyleText: () => (pluginStyleEl ? _String(pluginStyleEl.textContent || '') : null),
        getBorderRadius: () => (pluginPaneHostElement && pluginPaneHostElement.style ? pluginPaneHostElement.style.borderRadius || null : null),
        isOpen: () => !closed,
        getState: () => (closed || !schemaController ? null : schemaController.getMaskedState()),
        getNodeSnapshot: (target) =>
          buildOverlayNodeSnapshot(resolveOverlayTargetElement(bodyEl, header, target), inlineBodyFocusRoot, doc, inlineHeaderFocusRoot),
        getTargetViewportBox: (target) => readElementViewportBox(resolveOverlayTargetElement(bodyEl, header, target)),
      });
    }
    pluginPaneHostElement.style.display = 'block';
    updateNavVisualState(false);
    updatePluginNavVisualState(key, activeTheme, activePluginOwnerId, activePluginPageId);

    if (!isCanvas) {
      const specGetSchema = getOwn(spec, 'getSchema');
      const specSchema = getOwn(spec, 'schema');
      const specGetState = getOwn(spec, 'getState');
      const specState = getOwn(spec, 'state');
      const specOnChange = getOwn(spec, 'onChange');
      const specOnAction = getOwn(spec, 'onAction');
      try {
        const tree = typeof specGetSchema === 'function' ? _ReflectApply(specGetSchema, spec, []) : specSchema;
        const state = typeof specGetState === 'function' ? _ReflectApply(specGetState, spec, []) : specState || {};
        schemaController = createSchemaUiController(doc, bodyEl, {
          tree,
          state,
          onChange: typeof specOnChange === 'function' ? specOnChange : null,
          onAction: typeof specOnAction === 'function' ? specOnAction : null,
          themeAndI18n,
        });
      } catch (mountErr) {
        closePluginPane({ restoreNative: true });
        throw mountErr;
      }
    } else {
      const specRender = getOwn(spec, 'render');
      if (typeof specRender === 'function') {
        try {
          _ReflectApply(specRender, spec, [bodyEl, handle]);
        } catch (renderErr) {
          closePluginPane({ restoreNative: true });
          throw renderErr;
        }
      }
    }

    return handle;
  }

  function openPanel() {
    if (disposed || !mountedContentPane) return false;
    closePluginPane({ restoreNative: false });

    const activeTheme = ensureNativeSuppressed();
    hideOtherContentChildren();

    if (!paneHostElement || paneHostElement.parentElement !== mountedContentPane) {
      const nextHost = safeCreateElement('div');
      safeSetAttribute(nextHost, PANE_ATTR, 'true');
      applyShieldAttributes(nextHost, extraNoTranslateAttributes, safeSetAttribute);
      nextHost.style.width = '100%';
      nextHost.style.height = '100%';
      nextHost.style.overflow = 'hidden';
      const requirePanelShadow = (el, mode) => {
        const attached = safeAttachShadow(el, mode);
        if (!attached) throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
        return attached;
      };
      try {
        const nextShadow = requirePanelShadow(nextHost, SHADOW_MODES.CLOSED);
        paneHostElement = nextHost;
        shadowRoot = nextShadow;
        safeAppendChild(mountedContentPane, paneHostElement);
      } catch (shErr) {
        reportSafeWarn('host-settings-ui:openPanelShadow', shErr);
        paneHostElement = null;
        shadowRoot = null;
        isOpen = false;
        restoreNativeActiveSiblings();
        lastActiveTheme = null;
        restoreNativeContentChildren();
        throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED', { cause: shErr });
      }
    }
    syncHostThemeAttribute();
    paneHostElement.style.display = 'block';
    isOpen = true;
    activeNativeTabLabel = null;
    updateNavVisualState(true, activeTheme);
    updatePluginNavVisualState(null, null, null, null);
    renderPanel();
    void refresh();
    return true;
  }

  function closePanel(opts) {
    const restoreNative = getOwn(opts, 'restoreNative') !== false;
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
      } catch (err) {
        reportSafeWarn('host-settings-ui:detachSidebarClick', err);
      }
    }
    if (navClickTarget && navClickHandler) {
      try {
        safeRemoveEventListener(navClickTarget, 'click', navClickHandler);
      } catch (err) {
        reportSafeWarn('host-settings-ui:detachNavClick', err);
      }
    }
    clickHostElement = null;
    listClickHandler = null;
    navClickTarget = null;
    navClickHandler = null;
  }

  function attachNavClickListener(el) {
    if (!el) return;
    if (navClickTarget && navClickHandler) {
      try {
        safeRemoveEventListener(navClickTarget, 'click', navClickHandler);
      } catch (err) {
        reportSafeWarn('host-settings-ui:replaceNavClick', err);
      }
    }
    navClickTarget = el;
    navClickHandler = (ev) => {
      if (!isTrustedEvent(ev, el)) return;
      safePreventDefault(ev, domPrims);
      safeStopPropagation(ev, domPrims);
      openPanel();
    };
    safeAddEventListener(el, 'click', navClickHandler);
  }

  function stripClonedIds(rootEl) {
    if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
    const withIds = rootEl.querySelectorAll('[id]');
    for (let i = 0; i < withIds.length; i += 1) {
      safeRemoveAttribute(withIds[i], 'id');
    }
  }

  function isNativeFocusableButtonOrLink(el) {
    const tag = el && el.tagName ? _StringToUpperCase(_String(el.tagName)) : '';
    return tag === 'BUTTON' || tag === 'A';
  }

  function normalizeClonedTabItem(btn) {
    safeRemoveAttribute(btn, 'id');
    safeRemoveAttribute(btn, 'aria-current');
    safeRemoveAttribute(btn, 'aria-selected');
    safeRemoveAttribute(btn, 'data-state');
    safeRemoveAttribute(btn, 'data-active');
    const existingTabIndex = safeGetAttribute(btn, 'tabindex');
    if (existingTabIndex !== null && existingTabIndex !== undefined && _StringTrim(_String(existingTabIndex)) === '-1') {
      safeRemoveAttribute(btn, 'tabindex');
    }
    stripClonedIds(btn);
  }

  function ensureKeyboardActivatable(el, onActivate) {
    if (!el) return;
    if (isNativeFocusableButtonOrLink(el)) {
      const existingTabIndex = safeGetAttribute(el, 'tabindex');
      if (existingTabIndex !== null && existingTabIndex !== undefined && _StringTrim(_String(existingTabIndex)) === '-1') {
        safeSetAttribute(el, 'tabindex', '0');
      }
      const tag = el.tagName ? _StringToUpperCase(_String(el.tagName)) : '';
      const hasHref = tag === 'A' && safeGetAttribute(el, 'href') !== null;
      if (tag === 'BUTTON' || hasHref) return;
      if (existingTabIndex === null || existingTabIndex === undefined) {
        safeSetAttribute(el, 'tabindex', '0');
      }
      onTrusted(el, 'keydown', (ev) => {
        const evComposing = readEventPropSafe(ev, 'isComposing', domPrims.keyIsComposingGet, false) === true;
        const evKeyCode = readEventPropSafe(ev, 'keyCode', domPrims.keyKeyCodeGet, 0);
        const evKey = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
        if (!ev || evComposing || evKeyCode === 229) return;
        if (evKey === 'Enter' || evKey === ' ') {
          safePreventDefault(ev, domPrims);
          safeStopPropagation(ev, domPrims);
          onActivate();
        }
      });
      return;
    }
    const existingRole = safeGetAttribute(el, 'role');
    if (!existingRole) {
      safeSetAttribute(el, 'role', 'button');
    }
    const existingTabIndex = safeGetAttribute(el, 'tabindex');
    if (existingTabIndex === null || existingTabIndex === undefined || _StringTrim(_String(existingTabIndex)) === '-1') {
      safeSetAttribute(el, 'tabindex', '0');
    }
    onTrusted(el, 'keydown', (ev) => {
      const evComposing = readEventPropSafe(ev, 'isComposing', domPrims.keyIsComposingGet, false) === true;
      const evKeyCode = readEventPropSafe(ev, 'keyCode', domPrims.keyKeyCodeGet, 0);
      const evKey = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
      if (!ev || evComposing || evKeyCode === 229) return;
      if (evKey === 'Enter' || evKey === ' ') {
        safePreventDefault(ev, domPrims);
        safeStopPropagation(ev, domPrims);
        onActivate();
      }
    });
  }

  function buildNavItem(referenceItem, lang, listParent) {
    let btn;
    if (referenceItem && typeof referenceItem.cloneNode === 'function') {
      btn = referenceItem.cloneNode(true);
      normalizeClonedTabItem(btn);
      if (btn.tagName && _StringToUpperCase(_String(btn.tagName)) === 'BUTTON') {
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
    if (listParent && safeGetAttribute(listParent, 'role') === 'tablist') {
      safeSetAttribute(btn, 'role', 'tab');
      safeSetAttribute(btn, 'aria-selected', 'false');
    }
    applyShieldAttributes(btn, extraNoTranslateAttributes, safeSetAttribute);
    if (btn.style && !btn.style.cursor) {
      btn.style.cursor = 'pointer';
    }

    attachNavClickListener(btn);
    ensureKeyboardActivatable(btn, () => openPanel());

    return btn;
  }

  function findInsertReferenceAfterSettingsGroup(listParent, lastMatchedItem) {
    if (!listParent || !lastMatchedItem || lastMatchedItem.parentElement !== listParent) {
      return null;
    }
    let anchor = lastMatchedItem;
    const siblings = snapshotChildren(listParent.children);
    let idx = _ArrayIndexOf(siblings, anchor);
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
        } catch (err) {
          reportSafeWarn('host-settings-ui:removePluginNavItem', err);
        }
      }
    }
    pluginNavElements = [];
  }

  function buildPluginNavItem(referenceItem, page, listParent) {
    const pageTitle = getOwn(page, 'title');
    const pagePluginId = getOwn(page, 'pluginId');
    const pageId = getOwn(page, 'id');
    let btn;
    if (referenceItem && typeof referenceItem.cloneNode === 'function') {
      btn = referenceItem.cloneNode(true);
      normalizeClonedTabItem(btn);
      if (btn.tagName && _StringToUpperCase(_String(btn.tagName)) === 'BUTTON') {
        safeSetAttribute(btn, 'type', 'button');
      }
      if (typeof btn.querySelectorAll === 'function') {
        const innerBtns = btn.querySelectorAll('button');
        for (let i = 0; i < innerBtns.length; i += 1) {
          safeRemoveAttribute(innerBtns[i], 'id');
          safeSetAttribute(innerBtns[i], 'type', 'button');
        }
      }
      replaceLeafText(btn, pageTitle, doc, safeCreateElement, safeAppendChild);
    } else {
      btn = safeCreateElement('button');
      safeSetAttribute(btn, 'type', 'button');
      btn.textContent = pageTitle;
    }

    const pageKey = `${pagePluginId}:${pageId}`;
    safeSetAttribute(btn, PLUGIN_NAV_ATTR, pageKey);
    safeSetAttribute(btn, 'data-addon-host-owner', pagePluginId);
    safeSetAttribute(btn, 'data-addon-host-page-id', pageId);
    if (listParent && safeGetAttribute(listParent, 'role') === 'tablist') {
      safeSetAttribute(btn, 'role', 'tab');
      safeSetAttribute(btn, 'aria-selected', 'false');
    }
    applyShieldAttributes(btn, extraNoTranslateAttributes, safeSetAttribute);
    if (btn.style && !btn.style.cursor) {
      btn.style.cursor = 'pointer';
    }

    const openThisPage = () => {
      if (settingsPageCoordinator && typeof settingsPageCoordinator.openSettingsPage === 'function') {
        settingsPageCoordinator.openSettingsPage(pagePluginId, pageId);
      }
    };
    onTrusted(btn, 'click', (ev) => {
      safePreventDefault(ev, domPrims);
      safeStopPropagation(ev, domPrims);
      openThisPage();
    });
    ensureKeyboardActivatable(btn, openThisPage);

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
    if (!_ArrayIsArray(pages) || pages.length === 0) return;

    let anchor = navElement;
    for (let i = 0; i < pages.length; i += 1) {
      if (!_ObjectHasOwn(pages, i)) continue;
      const page = pages[i];
      if (!page || !getOwn(page, 'pluginId') || !getOwn(page, 'id')) continue;
      const btn = buildPluginNavItem(mountedReferenceItem, page, mountedListParent);
      const nextSib = anchor.nextSibling || null;
      if (nextSib && (domPrims.hasNativeDom || typeof mountedListParent.insertBefore === 'function')) {
        safeInsertBefore(mountedListParent, btn, nextSib);
      } else if (domPrims.hasNativeDom || typeof mountedListParent.appendChild === 'function') {
        safeAppendChild(mountedListParent, btn);
      }
      pushSafeOwn(pluginNavElements, btn);
      anchor = btn;
    }
    if (activePluginPageKey) {
      updatePluginNavVisualState(activePluginPageKey, lastActiveTheme, activePluginOwnerId, activePluginPageId);
    }
  }

  function attachSidebarClickListener(clickHost) {
    if (!clickHost) return;
    if (clickHostElement && listClickHandler) {
      safeRemoveEventListener(clickHostElement, 'click', listClickHandler, true);
    }
    clickHostElement = clickHost;
    listClickHandler = (ev) => {
      if (!isTrustedEvent(ev, clickHost)) return;
      const target = safeEventTarget(ev, domPrims);
      if (!target || !navElement) return;
      if (target === navElement || (navElement.contains && navElement.contains(target))) {
        return;
      }
      for (let i = 0; i < pluginNavElements.length; i += 1) {
        if (!_ObjectHasOwn(pluginNavElements, i)) continue;
        const pNav = pluginNavElements[i];
        if (pNav && (target === pNav || (pNav.contains && pNav.contains(target)))) {
          return;
        }
      }
      if (!clickHost || !clickHost.contains || !clickHost.contains(target)) return;
      if (target === clickHost || target === mountedListParent) return;
      let navItemEl = null;
      let cur = target;
      while (cur && cur !== clickHost && cur !== mountedListParent) {
        if (mountedListParent && typeof cur.contains === 'function' && cur.contains(mountedListParent)) {
          cur = cur.parentElement;
          continue;
        }
        const tag = typeof cur.tagName === 'string' ? _StringToUpperCase(_String(cur.tagName)) : '';
        const role = safeGetAttribute(cur, 'role');
        const clsLower = typeof cur.className === 'string' ? _StringToLowerCase(cur.className) : '';
        const isInteractiveTagOrRole =
          tag === 'BUTTON' ||
          tag === 'A' ||
          tag === 'LI' ||
          role === 'tab' ||
          role === 'button' ||
          role === 'menuitem';
        const isNonTabRole =
          role === 'heading' ||
          role === 'separator' ||
          role === 'presentation' ||
          role === 'none';
        const isNonTabClass =
          safeGetAttribute(cur, 'tabindex') === null &&
          (_StringIncludes(clsLower, 'header') ||
            _StringIncludes(clsLower, 'footer') ||
            _StringIncludes(clsLower, 'divider') ||
            _StringIncludes(clsLower, 'separator') ||
            _StringIncludes(clsLower, 'title') ||
            _StringIncludes(clsLower, 'heading') ||
            _StringIncludes(clsLower, 'spacer') ||
            _StringIncludes(clsLower, 'search') ||
            _StringIncludes(clsLower, 'version') ||
            _StringIncludes(clsLower, 'badge'));
        const textLen = _StringTrim(_String(cur.textContent || '')).length;
        const isLeafLikeSibling =
          cur.parentElement === mountedListParent &&
          !_ObjectHasOwn(NON_TAB_TAGS, tag) &&
          !isNonTabRole &&
          !isNonTabClass &&
          (!cur.children || cur.children.length <= 2) &&
          textLen >= 1 &&
          textLen <= 48;
        if (isInteractiveTagOrRole || isLeafLikeSibling) {
          navItemEl = cur;
          break;
        }
        cur = cur.parentElement;
      }
      if (!navItemEl || navItemEl === clickHost || navItemEl === mountedListParent) return;
      const clickedLabel = _StringTrim(_String(navItemEl.textContent || ''));
      activeNativeTabLabel = clickedLabel || null;
      if (!isOpen && !activePluginPageKey) return;
      closePanel({ restoreNative: false });
      closePluginPane({ restoreNative: true });
      if (!isOpen && !activePluginPageKey) {
        restoreNativeActiveSiblings();
        lastActiveTheme = null;
        restoreNativeContentChildren();
      }
    };
    safeAddEventListener(clickHost, 'click', listClickHandler, true);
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
    panelStyleEl = null;
    panelRootEl = null;
    statusBannerSlot = null;
    activeNativeTabLabel = null;
    pluginPaneHostElement = null;
    pluginShadowRoot = null;
    headerShadowRef = null;
    canvasHostElement = null;
    pluginStyleEl = null;
    pendingScrollToRemoteBridge = false;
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
      attachNavClickListener(existing);
      syncPluginNavItems();
      attachSidebarClickListener(mountedOuterSidebar || listParent);
      return true;
    }

    const lang = getLanguage();
    try {
      if (referenceItem && win && typeof win.getComputedStyle === 'function') {
        navInactiveColor = _String(win.getComputedStyle(referenceItem).color || '');
      }
    } catch (_e) {
      reportSafeWarn('host-settings-ui:readNavInactiveColor', _e);
      navInactiveColor = '';
    }
    const btn = buildNavItem(referenceItem, lang, listParent);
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
    attachSidebarClickListener(mountedOuterSidebar || listParent);
    return true;
  }

  function subtreeHasAnchorCandidate(node) {
    if (!node || node.nodeType !== 1) return false;
    if (isInsideExcludedAncestor(node)) return false;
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
    if (!_ArrayIsArray(mutations) || mutations.length === 0) return true;
    if (navElement) {
      if (!navElement.isConnected || !mountedListParent || !mountedListParent.isConnected) {
        return true;
      }
      return getLanguage() !== mountedLang;
    }
    for (let i = 0; i < mutations.length; i += 1) {
      if (!_ObjectHasOwn(mutations, i)) continue;
      const m = mutations[i];
      if (!m) return true;
      if (m.target && isInsideExcludedAncestor(m.target)) continue;
      if (m.target && m.target.nodeType === 1 && m.target.children && m.target.children.length <= 2) {
        if (matchAnchorGroupIndex(m.target.textContent) !== -1) return true;
      }
      const added = m.addedNodes;
      if (added && added.length > 0) {
        for (let j = 0; j < added.length; j += 1) {
          if (isInsideExcludedAncestor(added[j])) continue;
          if (subtreeHasAnchorCandidate(added[j])) return true;
        }
      }
    }
    return false;
  }

  function scheduleEnsureMount() {
    if (disposed || mountTimer || !timers.setTimeout) return;
    mountTimer = timers.setTimeout(() => {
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
      /** @type {(listener: () => void) => (() => void)} */
      const onSettingsPagesChange = settingsPageCoordinator.onChange;
      unsubSettingsPages = onSettingsPagesChange(() => {
        if (disposed) return;
        syncPluginNavItems();
        if (isOpen) renderPanel();
      });
    }
    if (themeAndI18n && typeof themeAndI18n.createThemeHandle === 'function') {
      try {
        const th = themeAndI18n.createThemeHandle();
        if (th && typeof th.onDidChange === 'function') {
          unsubTheme = th.onDidChange((snap) => {
            if (disposed) return;
            const snapMode = getOwn(snap, 'mode');
            syncHostThemeAttribute(snapMode ? snapMode : null);
            const isLightNow = resolveCurrentThemeMode(snapMode ? snapMode : null) === THEME_MODES.LIGHT;
            navInactiveColor = isLightNow ? '#334155' : '#cbd5e1';
            lastActiveTheme = null;
            if (isOpen || activePluginPageKey) {
              restoreNativeActiveSiblings();
              lastActiveTheme = suppressNativeActiveSiblings(snapMode ? snapMode : null);
              updateNavVisualState(isOpen, lastActiveTheme);
              updatePluginNavVisualState(activePluginPageKey, lastActiveTheme, activePluginOwnerId, activePluginPageId);
            }
          });
        }
      } catch (_e) {
        reportSafeWarn('host-settings-ui:subscribeTheme', _e);
        unsubTheme = null;
      }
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
      (win && win !== globalThis && typeof win.MutationObserver === 'function' ? win.MutationObserver : null) ||
      domPrims.MutationObserverCtor ||
      (win && typeof win.MutationObserver === 'function' ? win.MutationObserver : null);
    const observeTarget = doc && (doc.documentElement || doc.body);
    if (MO && observeTarget) {
      observer = new MO((mutations) => {
        if (disposed || mountTimer || !mutationsMayAffectSettingsMount(mutations)) return;
        scheduleEnsureMount();
      });
      const obsOpts = _ObjectCreate(null);
      defineSafeDataProp(obsOpts, 'childList', true);
      defineSafeDataProp(obsOpts, 'subtree', true);
      observer.observe(observeTarget, obsOpts);
    }
    if (doc && doc.readyState === 'loading') {
      domReadyHandler = () => {
        domReadyHandler = null;
        if (!disposed) ensureMount();
      };
      safeAddEventListener(doc, 'DOMContentLoaded', domReadyHandler, ONCE_LISTENER_OPTIONS);
    }
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (mountTimer) {
      if (timers.clearTimeout) timers.clearTimeout(mountTimer);
      mountTimer = null;
    }
    if (flashTimer) {
      if (timers.clearTimeout) timers.clearTimeout(flashTimer);
      flashTimer = null;
    }
    _SetForEach(activeCopyFlashTimers, (tid) => {
      if (timers.clearTimeout) timers.clearTimeout(tid);
    });
    _SetClear(activeCopyFlashTimers);
    if (domReadyHandler && doc) {
      try {
        safeRemoveEventListener(doc, 'DOMContentLoaded', domReadyHandler);
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:domReady', err);
      }
      domReadyHandler = null;
    }
    if (observer) {
      try {
        observer.disconnect();
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:observer', err);
      }
      observer = null;
    }
    if (unsubInlineHost) {
      try {
        unsubInlineHost();
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:unsubInlineHost', err);
      }
      unsubInlineHost = null;
    }
    if (unsubSettingsPages) {
      try {
        unsubSettingsPages();
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:unsubSettingsPages', err);
      }
      unsubSettingsPages = null;
    }
    if (unsubTheme) {
      try {
        unsubTheme();
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:unsubTheme', err);
      }
      unsubTheme = null;
    }
    if (unsubLocale) {
      try {
        unsubLocale();
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:unsubLocale', err);
      }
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
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:removeNav', err);
      }
    }
    if (paneHostElement && paneHostElement.parentNode) {
      try {
        safeRemoveChild(paneHostElement.parentNode, paneHostElement);
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:removePane', err);
      }
    }
    if (pluginPaneHostElement && pluginPaneHostElement.parentNode) {
      try {
        safeRemoveChild(pluginPaneHostElement.parentNode, pluginPaneHostElement);
      } catch (err) {
        reportSafeWarn('host-settings-ui:dispose:removePluginPane', err);
      }
    }
    navElement = null;
    navInactiveColor = '';
    paneHostElement = null;
    shadowRoot = null;
    panelStyleEl = null;
    panelRootEl = null;
    statusBannerSlot = null;
    activeNativeTabLabel = null;
    pluginPaneHostElement = null;
    pluginShadowRoot = null;
    headerShadowRef = null;
    canvasHostElement = null;
    pluginStyleEl = null;
    inlineHeaderStyleEl = null;
    canvasStyleEl = null;
    pendingScrollToRemoteBridge = false;
    mountedListParent = null;
    mountedOuterSidebar = null;
    mountedContentPane = null;
    mountedReferenceItem = null;
    mountedLang = null;
  }

  function focusAndScrollToRemoteBridgeSection() {
    if (!shadowRoot || typeof shadowRoot.querySelector !== 'function') return false;
    try {
      const bridgeEl = shadowRoot.querySelector('[data-ah-section="remote-bridge"]');
      if (!bridgeEl) return false;
      pendingScrollToRemoteBridge = false;
      if (typeof bridgeEl.scrollIntoView === 'function') {
        let reduceMotion = false;
        if (win && typeof win.matchMedia === 'function') {
          try {
            const mq = win.matchMedia('(prefers-reduced-motion: reduce)');
            reduceMotion = _Boolean(mq && mq.matches);
          } catch (mqErr) {
            reportSafeWarn('host-settings-ui:matchMediaReducedMotion', mqErr);
          }
        }
        const scrollOpts = _ObjectCreate(null);
        defineSafeDataProp(scrollOpts, 'behavior', reduceMotion ? 'auto' : 'smooth');
        defineSafeDataProp(scrollOpts, 'block', 'center');
        bridgeEl.scrollIntoView(scrollOpts);
      }
      const existingTabIndex = safeGetAttribute(bridgeEl, 'tabindex');
      if (existingTabIndex === null || existingTabIndex === undefined) {
        safeSetAttribute(bridgeEl, 'tabindex', '-1');
      }
      if (typeof bridgeEl.focus === 'function') {
        bridgeEl.focus();
      }
      return true;
    } catch (_e) {
      reportSafeWarn('host-settings-ui:focusRemoteBridge', _e);
      return false;
    }
  }

  function openHostBridgeSection() {
    if (disposed) return false;
    pendingScrollToRemoteBridge = true;
    const opened = openPanel();
    if (!opened || !shadowRoot) {
      pendingScrollToRemoteBridge = false;
      return false;
    }
    focusAndScrollToRemoteBridgeSection();
    return true;
  }

  return _ObjectFreeze({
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
    isMounted: () => _Boolean(navElement && navElement.isConnected),
    isOpen: () => isOpen,
    getActivePluginPageKey: () => activePluginPageKey,
    getSettingsUiState: () =>
      _ObjectFreeze({
        isOpen,
        activePluginPageKey,
        activeNativeTabLabel,
        nativePanelVisible: _Boolean(!isOpen && !activePluginPageKey && mountedContentPane && mountedContentPane.isConnected !== false),
        inlineOverlayId: activeInlineOverlayId,
      }),
    getClosedShadowRoots: () => {
      const roots = [];
      if (shadowRoot) pushSafeOwn(roots, shadowRoot);
      if (pluginShadowRoot) pushSafeOwn(roots, pluginShadowRoot);
      if (headerShadowRef) pushSafeOwn(roots, headerShadowRef);
      return _ObjectFreeze(roots);
    },
    getElements: () => ({
      navElement,
      pluginNavElements: _ArraySlice(pluginNavElements),
      paneHostElement,
      pluginPaneHostElement,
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
