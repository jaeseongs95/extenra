export type SurfaceKind = 'desktop' | 'remote-web';
export type LayoutMode = 'desktop' | 'compact' | 'mobile';
export type TrustLevel = 'trusted' | 'restricted';

export type HostDiagnosticCategory =
  | 'auth'
  | 'network'
  | 'timeout'
  | 'validation'
  | 'permission'
  | 'conflict'
  | 'filesystem'
  | 'unavailable'
  | 'rate_limit'
  | 'internal';

export type DiagnosticCategory = HostDiagnosticCategory;

export interface HostDiagnostic {
  readonly code: string;
  readonly category: HostDiagnosticCategory;
  readonly httpStatus: number | null;
  readonly retryable: boolean;
  readonly safeSummary: string;
}

export interface SanitizedError extends HostDiagnostic {
  readonly reason: string;
}

export interface SanitizeErrorOptions {
  readonly fallbackCode?: string;
  readonly maxSummaryLength?: number;
}

export interface UiCondition {
  field?: string;
  eq?: unknown;
  neq?: unknown;
  in?: unknown[];
  truthy?: boolean;
  all?: UiCondition[];
  any?: UiCondition[];
}

export type UiNodeType =
  | 'stack'
  | 'row'
  | 'section'
  | 'heading'
  | 'text'
  | 'badge'
  | 'divider'
  | 'alert'
  | 'button'
  | 'toggle'
  | 'input'
  | 'textarea'
  | 'select'
  | 'segmented'
  | 'tabs'
  | 'slider'
  | 'progress'
  | 'list';

export interface UiNode {
  type: UiNodeType;
  id?: string;
  title?: string;
  text?: string;
  label?: string;
  field?: string;
  value?: unknown;
  placeholder?: string;
  tooltip?: string;
  error?: string | null;
  inputMode?: string;
  variant?: 'default' | 'primary' | 'success' | 'warning' | 'danger';
  tone?: 'default' | 'muted';
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  inputType?: 'text' | 'password' | 'number' | 'url';
  rows?: number;
  min?: number;
  max?: number;
  step?: number;
  actionId?: string;
  submitActionId?: string;
  payload?: unknown;
  options?: Array<string | { value: string; label?: string }>;
  items?: Array<
    | string
    | {
        id?: string;
        label?: string;
        text?: string;
        subtitle?: string;
        badges?: Array<string | { label: string; variant?: 'default' | 'success' | 'warning' | 'danger' }>;
        actions?: Array<{
          actionId: string;
          label?: string;
          variant?: 'default' | 'primary' | 'danger';
          disabled?: boolean;
          payload?: unknown;
        }>;
        actionId?: string;
        actionLabel?: string;
        payload?: unknown;
      }
  >;
  disabled?: boolean;
  visibleWhen?: UiCondition;
  disabledWhen?: UiCondition;
  children?: UiNode[];
}

export interface PlacementSpec {
  zone?: 'anchor' | 'surface-center' | 'corner' | 'sheet' | 'drawer';
  anchorEl?: Element | null;
  anchorRect?: { left: number; top: number; width: number; height: number; right?: number; bottom?: number } | null;
  anchorKey?: string;
  prefer?: 'top' | 'bottom' | 'left' | 'right' | 'top-start' | 'top-center' | 'top-end' | 'bottom-start' | 'bottom-center' | 'bottom-end';
  corner?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  side?: 'left' | 'right';
  surface?: string;
  offset?: number;
  margin?: number;
  width?: number;
  height?: number;
  maxWidth?: number;
  maxHeight?: number;
  mobileBreakpointPx?: number;
  disableMobileSheet?: boolean;
}

export interface OverlayOptions {
  title?: string;
  getTitle?: () => string;
  placement?: PlacementSpec;
  tree?: UiNode;
  state?: Record<string, unknown>;
  closable?: boolean;
  showLocaleSwitch?: boolean;
  closeOnOutsideClick?: boolean;
  onChange?: (ev: { field?: string; value: unknown; state: Record<string, unknown> }) => void;
  onAction?: (ev: { actionId: string; payload?: unknown; state: Record<string, unknown> }) => void;
  onClose?: () => void;
}

export interface AttributionBadgeFacade {
  readonly textContent: string;
  readonly tagName: 'SPAN';
  readonly role: 'note';
}

export interface OverlayHandle {
  readonly overlayId?: string;
  readonly kind: 'popup' | 'modal' | 'panel' | 'inline-settings';
  readonly surfaceMode?: 'popup' | 'modal' | 'panel' | 'inline-settings';
  readonly element: Element | null;
  readonly bodyEl: Element | null;
  readonly attributionBadge: AttributionBadgeFacade;
  pushEscapeHandler?(fn: () => boolean | void): () => void;
  getPlacement(): Record<string, unknown> | null;
  reposition(): Record<string, unknown> | null;
  update(nextTree?: UiNode, nextState?: Record<string, unknown>): void;
  setTitle?(title: string): void;
  getState(): Record<string, unknown> | null;
  getElementById(nodeId: string): Element | null;
  close(): boolean;
}

export interface StatusItemClickEvent {
  readonly pluginId: string;
  readonly itemId: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly anchorEl: Element | null;
}

export interface StatusItemSpec {
  id: string;
  label?: string;
  getLabel?: () => string;
  surfaces?: SurfaceKind[];
  icon?: string;
  tooltip?: string;
  badge?: string | null;
  align?: 'left' | 'right';
  priority?: number;
  onClick?: (ev: StatusItemClickEvent) => void;
}

export interface StatusItemHandle {
  readonly id: string;
  update(patch: Partial<Omit<StatusItemSpec, 'id' | 'onClick'>>): void;
  dispose(): void;
}

export interface SectionActionClickEvent {
  readonly pluginId: string;
  readonly actionId: string;
  readonly target: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly anchorEl: Element | null;
}

export interface SectionActionSpec {
  id: string;
  target: string;
  label?: string;
  getLabel?: () => string;
  surfaces?: SurfaceKind[];
  icon?: string;
  tooltip?: string;
  badge?: string | null;
  order?: number;
  onClick?: (ev: SectionActionClickEvent) => void;
}

export interface SectionActionHandle {
  readonly id: string;
  readonly target: string;
  update(patch: Partial<Omit<SectionActionSpec, 'id' | 'target' | 'onClick'>>): void;
  dispose(): void;
}

export interface SettingsPageSpec {
  id: string;
  title: string;
  getTitle?: () => string;
  /** Show host-owned [한국어|EN] global locale switch in the Settings Page header (default: true). */
  showLocaleSwitch?: boolean;
  order?: number;
  width?: number;
  schema?: UiNode;
  state?: Record<string, unknown>;
  getSchema?: () => UiNode;
  getState?: () => Record<string, unknown>;
  onChange?: (ev: { field?: string; value: unknown; state: Record<string, unknown> }) => void;
  onAction?: (ev: { actionId: string; payload?: unknown; state: Record<string, unknown> }) => void;
  render?: (canvasRoot: Element, handle: OverlayHandle) => void;
  onClose?: () => void;
}

export type SecretsPersistenceMode = 'os-encrypted' | 'remote-bridge' | 'session-memory' | 'none' | 'unavailable';

export interface NetSecretHeaderSpec {
  secretKey: string;
  prefix?: string;
  suffix?: string;
}

export interface NetFetchResponse {
  ok: boolean;
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  bodyText?: string;
  url?: string;
  channel?: 'https' | 'localLoopback';
  reason?: string;
  diagnostic?: HostDiagnostic;
  aborted?: boolean;
  text?(): Promise<string>;
  json?(): Promise<unknown>;
}

export interface NetPortLease {
  readonly ok: boolean;
  readonly pluginId?: string;
  readonly target?: string;
  readonly host?: '127.0.0.1';
  readonly port?: number;
  readonly origin?: string;
  readonly leaseId?: string;
  readonly preferredPort?: number | null;
  readonly fallbackUsed?: boolean;
  readonly allocatedAt?: string;
  readonly hostPid?: number | null;
  readonly reason: string | null;
  readonly diagnostic?: HostDiagnostic;
}

export interface NetPortAllocateOptions {
  forceRotate?: boolean;
}

export interface NetPortReleaseResult {
  readonly ok: boolean;
  readonly pluginId?: string;
  readonly target?: string;
  readonly released: boolean;
  readonly reason: string | null;
  readonly diagnostic?: HostDiagnostic;
}

export interface NetPortListResult {
  readonly ok: boolean;
  readonly ports: readonly NetPortLease[];
  readonly reason: string | null;
  readonly diagnostic?: HostDiagnostic;
}

export interface RemoteBridgeState {
  readonly available: boolean;
  readonly connected: boolean;
  readonly baseUrl: string | null;
}

export interface DisposableStore {
  readonly isDisposed: boolean;
  add<T extends (() => void) | { dispose(): void } | { unregister(): void }>(disposable: T): T;
  dispose(): void;
}

export interface AddonManifestUpdateSpec {
  github: string;
  assetName?: string;
  checksumAsset?: string;
  channel?: 'stable' | 'prerelease';
}

export interface HostUpdateSummary {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly updateAvailable: boolean;
  readonly restartRequired: boolean;
  readonly stagedVersion: string | null;
}

export interface PluginUpdateStatus {
  readonly ok: boolean;
  readonly supported: boolean;
  readonly pluginId: string;
  readonly currentVersion?: string | null;
  readonly latestVersion?: string | null;
  readonly updateAvailable: boolean;
  readonly releaseTag?: string | null;
  readonly releaseUrl?: string | null;
  readonly publishedAt?: string | null;
  readonly source?: string | null;
  readonly trustedSource?: boolean;
  readonly reason: string | null;
  readonly diagnostic?: HostDiagnostic;
  readonly checkedAt?: string | null;
  readonly pendingTrustApproval?: boolean;
  readonly host?: HostUpdateSummary;
}

export interface PluginUpdateRequestResult {
  readonly ok: boolean;
  readonly supported: boolean;
  readonly applied: boolean;
  readonly pluginId: string;
  readonly version?: string | null;
  readonly requiresTrustApproval?: boolean;
  readonly liveRendererBundleSha256?: string | null;
  readonly verifiedTier?: string | null;
  readonly signatureVerified?: boolean;
  readonly reason: string | null;
  readonly diagnostic?: HostDiagnostic;
}

export interface PluginUpdateStatusChangeEvent {
  readonly kind: string;
  readonly pluginId: string;
  readonly plugin: PluginUpdateStatus | null;
  readonly host: HostUpdateSummary | null;
}

export interface AddonUpdatesApi {
  getStatus(): Promise<PluginUpdateStatus>;
  check(): Promise<PluginUpdateStatus>;
  requestUpdate(): Promise<PluginUpdateRequestResult>;
  onStatusChange(cb: (event: PluginUpdateStatusChangeEvent) => void): () => void;
}

export interface AddonContextV3 {
  readonly apiVersion: 3;
  readonly meta: {
    readonly pluginId: string;
    readonly displayName: string;
    readonly version: string;
    readonly trustLevel: TrustLevel;
    readonly sourceSchemaVersion: 4;
  };
  readonly env: {
    readonly surface: SurfaceKind;
    readonly hostVersion: string;
    readonly layoutMode: LayoutMode;
    readonly capabilities: {
      readonly hasLocalLoopback: boolean;
      readonly hasRemoteHostBridge?: boolean;
      readonly hasNetHttps: boolean;
      readonly hasSecrets: boolean;
      readonly secretsPersistence: SecretsPersistenceMode;
      readonly hasConfigBridge: boolean;
      readonly hasConfigBackups?: boolean;
      readonly hasSettingsBridge: boolean;
      readonly hasDocumentTransform: boolean;
      readonly hasStructuredDiagnostics: boolean;
    };
    getRemoteBridgeState(): RemoteBridgeState;
    onRemoteBridgeChange(cb: (state: RemoteBridgeState) => void): () => void;
    openExternal(url: string): Promise<{ ok: boolean; reason: string | null; diagnostic?: HostDiagnostic }>;
  };
  readonly theme: {
    getMode(): 'dark' | 'light';
    getTokens(): Readonly<Record<string, string>>;
    getTokenCss(): string;
    onDidChange(cb: (snap: { mode: 'dark' | 'light'; tokens: Readonly<Record<string, string>> }) => void): () => void;
  };
  readonly i18n: {
    getLocale(): string;
    getLanguage(): string;
    setLocale(locale: string, opts?: { persist?: boolean }): string;
    t(key: string, dictOrParams?: Record<string, unknown>, params?: Record<string, unknown>): string;
    createTranslator(bundles: Record<string, Record<string, string>>): (key: string, params?: Record<string, unknown>) => string;
    onDidChange(cb: (locale: string) => void): () => void;
  };
  readonly ui: {
    showToast(opts: string | { message: string; title?: string; variant?: 'info' | 'success' | 'warning' | 'error'; durationMs?: number; action?: { label: string; onClick: () => void } }): { readonly id: string; dismiss(): void };
    confirm(
      opts:
        | string
        | {
            title?: string;
            message: string;
            details?: string | string[];
            codeBlock?: string;
            variant?: 'default' | 'warning' | 'danger';
            confirmLabel?: string;
            cancelLabel?: string;
            destructive?: boolean;
          }
    ): Promise<boolean>;
    prompt(opts: string | { title?: string; message: string; defaultValue?: string; placeholder?: string; inputType?: 'text' | 'password'; confirmLabel?: string; cancelLabel?: string }): Promise<string | null>;
    registerCommand(
      commandId: string,
      spec: { label?: string; getLabel?: () => string; shortcut?: string; run: (...args: unknown[]) => unknown }
    ): { update(patch: { label?: string; getLabel?: () => string; run?: (...args: unknown[]) => unknown }): void; unregister(): void; dispose(): void };
    listCommands(): Array<{ pluginId: string; actionId: string; label: string }>;
    invokeCommand(targetPluginId: string, commandId: string, ...args: unknown[]): unknown;
    registerStatusItem(spec: StatusItemSpec): StatusItemHandle;
    registerSectionAction(spec: SectionActionSpec): SectionActionHandle;
    hasSectionTarget(targetId: string): boolean;
    openHostBridgeDialog(): { ok: boolean; reason: string | null; diagnostic?: HostDiagnostic };
    registerSettingsPage(spec: SettingsPageSpec): { readonly id: string; open(): OverlayHandle | null; update(nextSchema?: UiNode, nextState?: Record<string, unknown>): void; dispose(): void };
    openPopup(opts: OverlayOptions): OverlayHandle;
    openModal(opts: OverlayOptions): OverlayHandle;
    openPanel(opts: OverlayOptions): OverlayHandle;
    mountCanvas(slotId: string, opts?: Record<string, unknown>): Record<string, unknown> | null;
    createStyleElementSafe(cssText: string): HTMLStyleElement;
    injectStyle(styleId: string, cssText: string, opts?: Record<string, unknown>): unknown;
    removeStyle(styleId: string): boolean;
    getSurfaceBounds(surfaceIdOrOpts?: string | { surface?: string; anchorEl?: Element | null }): Record<string, unknown>;
    getActiveSurface(): Record<string, unknown>;
    listSurfaces(): readonly string[];
  };
  readonly storage: {
    get<T = unknown>(key: string): Promise<T | undefined>;
    getAll(): Promise<Record<string, unknown>>;
    has(key: string): Promise<boolean>;
    getQuota(): Promise<{ usedBytes: number; maxBytes: number; remainingBytes: number; keyCount: number }>;
    compareAndSet(key: string, expectedValue: unknown, nextValue: unknown, opts?: { ttlMs?: number }): Promise<boolean>;
    set(key: string, value: unknown, opts?: { ttlMs?: number }): Promise<boolean>;
    setMany(entries: Record<string, unknown>, opts?: { ttlMs?: number }): Promise<boolean>;
    delete(key: string): Promise<boolean>;
    keys(): Promise<string[]>;
    clear(): Promise<void>;
    getPersistenceMode(): 'host-file' | 'gm-storage' | 'extension-storage' | 'local-storage' | 'memory' | 'unavailable';
    onDidChange(cb: (ev: { key: string; oldValue: unknown; newValue: unknown }) => void): () => void;
  };
  readonly events: {
    on(topic: string, handler: (payload: unknown, meta: { topic: string; sourcePluginId: string }) => void): () => void;
    once(topic: string, handler: (payload: unknown, meta: { topic: string; sourcePluginId: string }) => void): () => void;
    emit(topic: string, payload?: unknown): number;
  };
  readonly services: {
    provide(
      serviceName: string,
      impl: Record<string, (...args: unknown[]) => unknown>,
      opts?: { allowedCallers?: string[]; visibility?: 'host-only' }
    ): { readonly name: string; dispose(): void };
    has(serviceName: string): boolean;
    list(): ReadonlyArray<{ readonly name: string; readonly providerPluginId: string; readonly methods: readonly string[] }>;
    call<T = unknown>(serviceName: string, methodName: string, ...args: unknown[]): T;
    onDidChange(serviceName: string, cb: (ev: { serviceName: string; available: boolean; action: 'provide' | 'dispose' }) => void): () => void;
    whenReady(serviceName: string, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<boolean>;
  };
  readonly lifecycle: {
    readonly signal: AbortSignal | null;
    readonly isVisible: boolean;
    onVisibilityChange(cb: (ev: { visible: boolean; reason: string }) => void): () => void;
    whenDomReady(): Promise<boolean>;
    setTimeout(fn: () => void, delayMs?: number): unknown;
    clearTimeout(id: unknown): void;
    setInterval(fn: () => void, intervalMs?: number): unknown;
    clearInterval(id: unknown): void;
    createDisposableStore(): DisposableStore;
    onDispose(fn: () => void): void;
    addManagedListener(target: EventTarget, type: string, listener: (ev: Event) => void, opts?: boolean | AddEventListenerOptions): () => void;
    runSafe<T>(fn: () => T): T | undefined;
    dispose(): void;
  };
  readonly clipboard: {
    writeText(text: string): Promise<{ ok: boolean; reason: string | null; diagnostic?: HostDiagnostic }>;
  };
  readonly files: {
    exportText(opts: { filename?: string; content: string; mimeType?: string }): Promise<{ ok: boolean; filename?: string; reason: string | null; diagnostic?: HostDiagnostic }>;
    importText(opts?: { accept?: string; maxBytes?: number }): Promise<{ ok: boolean; cancelled?: boolean; name?: string; size?: number; text?: string; reason: string | null; diagnostic?: HostDiagnostic }>;
  };
  readonly security: {
    redactText(text: string): string;
    sanitizeError(err: unknown, opts?: SanitizeErrorOptions): SanitizedError;
  };
  readonly updates: AddonUpdatesApi;
  readonly net?: {
    canFetch(url: string): { readonly allowed: boolean; readonly channel: string | null; readonly reason: string | null; readonly requiresUserApproval: boolean };
    fetch(
      url: string,
      init?: {
        method?: string;
        headers?: Record<string, string>;
        secretHeaders?: Record<string, string | NetSecretHeaderSpec>;
        body?: string;
        timeoutMs?: number;
        signal?: AbortSignal;
      }
    ): Promise<NetFetchResponse>;
    resolvePort(target: string): Promise<NetPortLease>;
    allocatePort(target: string, options?: NetPortAllocateOptions): Promise<NetPortLease>;
    releasePort(target: string): Promise<NetPortReleaseResult>;
    listPorts(): Promise<NetPortListResult>;
  };
  readonly secrets?: {
    set(key: string, value: string): Promise<{ ok: boolean; key?: string; persistence?: SecretsPersistenceMode; updatedAt?: string; reason?: string | null; diagnostic?: HostDiagnostic }>;
    has(key: string): Promise<boolean>;
    delete(key: string): Promise<boolean>;
    keys(): Promise<string[]>;
    getPersistenceMode(): SecretsPersistenceMode;
    onDidChange(cb: (ev: { action: 'set' | 'delete'; key: string }) => void): () => void;
    /** Exposed ONLY when manifest declares `permissions.secrets.allowRead: true`. */
    get?(key: string): Promise<string | undefined>;
  };
  readonly dom?: {
    getNoTranslateSelector(): string;
    observeRegion(selector: string, callback: (records: unknown[]) => void, opts?: Record<string, unknown>): { disconnect(): void };
    observeMutations(
      targetOrSelector: Element | string | null,
      callback: (records: unknown[]) => void,
      opts?: { childList?: boolean; subtree?: boolean; attributes?: boolean; attributeFilter?: string[]; characterData?: boolean; debounceMs?: number; ignoreHostOwned?: boolean }
    ): { takeRecords(): unknown[]; pauseWhile<T>(fn: () => T): T; disconnect(): void };
    queryAnchor(anchorKey: string): Element | null;
    listAnchors(): readonly string[];
    isElementInsideIgnored(nodeOrEvent: unknown, opts?: { ignoreElements?: Element[] }): boolean;
    mountSlot(slotId: string, opts?: Record<string, unknown>): Record<string, unknown> | null;
    unmountSlot(slotId: string): boolean;
  };
  readonly configBridge?: {
    readonly scopes: ReadonlyArray<{
      readonly scopeId: string;
      readonly access: 'ro' | 'rw';
      readonly maxBytes: number;
      readonly displayPath?: string | null;
      readonly supportsRefresh?: boolean;
      readonly supportsBackups?: boolean;
      readonly actions?: readonly string[];
    }>;
    read(scopeId: string): Promise<Record<string, unknown>>;
    write(
      scopeId: string,
      nextDataOrRawJson: Record<string, unknown> | string,
      opts?: { expectedSha256?: string | null }
    ): Promise<Record<string, unknown> & { hostRefreshed?: boolean; hostRefreshReason?: string | null; diagnostic?: HostDiagnostic; hostRefreshDiagnostic?: HostDiagnostic }>;
    refresh?(
      scopeId: string
    ): Promise<{ ok: boolean; scopeId: string; hostRefreshed: boolean; hostRefreshReason: string | null; reason: string | null; diagnostic?: HostDiagnostic; hostRefreshDiagnostic?: HostDiagnostic }>;
    invokeAction?(
      scopeId: string,
      actionId: string,
      payload?: Record<string, unknown>
    ): Promise<Record<string, unknown> & { ok: boolean; scopeId?: string; actionId?: string; reason?: string | null; diagnostic?: HostDiagnostic; hostRefreshDiagnostic?: HostDiagnostic }>;
    listBackups?(
      scopeId: string
    ): Promise<{ ok: boolean; scopeId: string; backups: Array<{ fileName: string; sizeBytes: number; modifiedAt: string }>; reason: string | null; diagnostic?: HostDiagnostic }>;
    restoreBackup?(
      scopeId: string,
      opts?: { backupFileName?: string | null; expectedSha256?: string | null }
    ): Promise<Record<string, unknown> & { restoredFrom?: string; diagnostic?: HostDiagnostic; hostRefreshDiagnostic?: HostDiagnostic }>;
  };
  readonly settingsBridge?: {
    get(): Record<string, unknown> | null;
    getSettings(): Record<string, unknown> | null;
    getSnapshot(): Record<string, unknown> | null;
    onChange(cb: (snapshot: Record<string, unknown> | null) => void): () => void;
    onSettingsChange(cb: (snapshot: Record<string, unknown> | null) => void): () => void;
    onDidChange(cb: (snapshot: Record<string, unknown> | null) => void): () => void;
    saveSettings(nextData: Record<string, unknown>): Promise<{ ok: boolean; reason: string | null; snapshot: Record<string, unknown> | null; diagnostic?: HostDiagnostic }>;
    save(nextData: Record<string, unknown>): Promise<{ ok: boolean; reason: string | null; snapshot: Record<string, unknown> | null; diagnostic?: HostDiagnostic }>;
  };
}

export interface AddonManifestCompatibility {
  hostProfile?: string;
  hostProfiles?: string[];
  excludeHostProfiles?: string[];
  surfaces?: SurfaceKind[];
  minHostVersion?: string;
}

export type RendererEntryMode = 'none' | 'bundle';

export interface RendererBundleSpec {
  rootDir: string;
  entryFile: string;
  format: 'cjs';
  excludeDirs?: string[];
}

export interface AddonManifestIntegrity {
  rendererBundleSha256?: string | null;
  mainHookBundleSha256?: string | null;
}

export interface AddonManifestUiPermissions {
  toasts?: boolean;
  dialogs?: boolean;
  overlays?: boolean;
  commands?: boolean;
  statusItems?: boolean;
  sectionActions?: boolean;
  settingsPages?: boolean;
  canvas?: boolean;
}

export type AddonManifestUiSlotKind =
  | 'title-bar'
  | 'sidebar'
  | 'overview-pane'
  | 'status-bar'
  | 'composer-toolbar'
  | 'settings-pane'
  | 'page-section'
  | 'aux-pane'
  | 'modal'
  | 'overlay'
  | 'theme'
  | 'document-transform'
  | 'custom';

export interface AddonManifestUiSlot {
  slot: AddonManifestUiSlotKind;
  slotId: string;
  anchor?: string;
  exclusive?: boolean;
  scope?: 'addon-owned-slot' | 'native-host-only';
  shadow?: boolean;
}

export interface AddonManifestIsolation {
  noTranslate?: boolean;
  i18nSelfManaged?: boolean;
  respectsNoTranslate?: boolean;
  storageNamespace?: string;
  ipcChannelPrefix?: string;
}

export interface AddonManifestConfigScope {
  scopeId: string;
  access: 'ro' | 'rw';
  maxBytes?: number;
}

export interface AddonManifestConfigBridge {
  scopes: AddonManifestConfigScope[];
}

export interface AddonManifestV4 {
  $schema?: string;
  schemaVersion: 4;
  apiVersion?: 3;
  pluginId: string;
  displayName: string;
  description?: string;
  version: string;
  trustLevel?: TrustLevel;
  compatibility?: AddonManifestCompatibility;
  capabilities: Array<'renderer' | 'mainHook'>;
  entry: {
    rendererBundle?: RendererBundleSpec | null;
    mainHookScript?: string | null;
  };
  integrity?: AddonManifestIntegrity;
  permissions?: {
    ui?: AddonManifestUiPermissions;
    storage?: { maxBytes?: number; namespace?: string };
    secrets?: { maxKeys?: number; maxBytes?: number; allowRead?: boolean };
    events?: { subscribe?: string[]; emit?: string[] };
    services?: {
      provide?: Array<{ name: string; allowedCallers?: string[] }>;
      consume?: string[];
    };
    net?: {
      httpsHosts?: string[];
      userApprovedHttps?: boolean;
      localLoopback?: Array<number | string>;
    };
    dom?: {
      documentTransform?: boolean;
      anchors?: string[];
    };
    configBridge?: AddonManifestConfigBridge;
  };
  settingsBridge?: {
    fileName: string;
    maxBytes?: number;
    /** Reject plaintext secret-like keys/values in settings files (default: true). */
    rejectSecrets?: boolean;
  };
  configBridge?: AddonManifestConfigBridge;
  update?: AddonManifestUpdateSpec;
  uiSlots?: AddonManifestUiSlot[];
  isolation?: AddonManifestIsolation;
  loadOrder?: number;
}

export interface AddonDefinition {
  manifest?: AddonManifestV4;
  setup(ctx: AddonContextV3): void | Promise<void>;
}

export function defineAddon(def: AddonDefinition): Readonly<AddonDefinition & { apiVersion: 3 }>;
export function h(
  type: UiNodeType,
  props?: Omit<UiNode, 'type' | 'children'>,
  children?: Array<UiNode | null | undefined | false>
): UiNode;
export function h(type: UiNodeType, children: Array<UiNode | null | undefined | false>): UiNode;

export interface TestHostOptions {
  surface?: SurfaceKind;
  hostVersion?: string;
  viewport?: { width: number; height: number };
  locale?: string;
  themeMode?: 'dark' | 'light';
  remoteBridgeConnected?: boolean;
  uiAnchors?: Record<string, string[]>;
  uiSectionTargets?: Record<string, { rootSelectors?: string[]; headingTexts?: string[]; containerSelectors?: string[]; insertPosition?: 'before-first-child' | 'append' | 'prepend' }>;
  onOpenHostBridgeDialog?: () => boolean;
  onClipboardWrite?: (text: string) => { ok: boolean; reason: string | null } | Promise<{ ok: boolean; reason: string | null }>;
  onOpenExternal?: (url: string) => { ok: boolean; reason: string | null } | Promise<{ ok: boolean; reason: string | null }>;
  netHandler?: (pluginId: string, url: string, init?: Record<string, unknown>) => Promise<NetFetchResponse> | NetFetchResponse;
  configScopes?: Record<
    string,
    {
      data: Record<string, unknown>;
      sha256?: string;
      hostRefreshed?: boolean;
      hostRefreshReason?: string | null;
      supportsRefresh?: boolean;
      supportsBackups?: boolean;
      actions?: string[];
    }
  >;
  onConfigScopeRefresh?: (
    scopeId: string,
    meta: { pluginId: string; kind: 'write' | 'refresh' | 'refresh-server'; serverName?: string }
  ) => { hostRefreshed: boolean; hostRefreshReason?: string | null } | null | undefined | Promise<{ hostRefreshed: boolean; hostRefreshReason?: string | null } | null | undefined>;
  onConfigScopeAction?: (
    scopeId: string,
    actionId: string,
    payload: Record<string, unknown>,
    meta: { pluginId: string }
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  initialSettings?: Record<string, Record<string, unknown>>;
  initialPortAllocations?: Record<
    string,
    Record<
      string,
      number | { port: number; preferredPort?: number | null; fallbackUsed?: boolean; leaseId?: string }
    >
  >;
  updateState?: Record<string, Partial<PluginUpdateStatus>>;
  onPluginUpdateRequest?: (pluginId: string) => Partial<PluginUpdateRequestResult> | Promise<Partial<PluginUpdateRequestResult>>;
}

export interface MountedBundleResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly entryKey: string;
  readonly execRes: Record<string, unknown>;
}

export interface MountedPluginDirResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly entryKey: string;
  readonly manifest: AddonManifestV4;
  readonly rendererBundleSha256: string;
  readonly fileCount: number;
}

export interface ToastSnapshot {
  readonly id: string;
  readonly pluginId: string;
  readonly variant: 'info' | 'success' | 'warning' | 'error';
  readonly title: string;
  readonly message: string;
  readonly role: 'status' | 'alert';
  readonly ariaLive: 'polite' | 'assertive';
  readonly attributionText: string;
  readonly durationMs: number;
  readonly paused: boolean;
  readonly hasAction: boolean;
  readonly actionLabel: string | null;
}

export interface DialogSnapshot {
  readonly id: string;
  readonly pluginId: string;
  readonly mode: 'confirm' | 'prompt';
  readonly role: 'dialog' | 'alertdialog';
  readonly title: string;
  readonly message: string;
  readonly details: readonly string[];
  readonly codeBlock: string | null;
  readonly confirmVariant: 'primary' | 'warning' | 'danger';
  readonly destructive: boolean;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly inputType: 'text' | 'password' | null;
  readonly defaultValue: string | null;
  readonly value: string | null;
  readonly placeholder: string | null;
  readonly focusedControl: 'confirm' | 'cancel' | 'input' | 'other';
}

export interface LocaleSwitchSnapshot {
  readonly visible: boolean;
  readonly locale: string;
  readonly koPressed: boolean;
  readonly enPressed: boolean;
  readonly koLabel: string;
  readonly enLabel: string;
}

export interface OverlayPlacementSnapshot {
  readonly zone: string | null;
  readonly requestedZone: string | null;
  readonly autoMobileSheet: boolean;
  readonly left: number | null;
  readonly top: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly side: string | null;
  readonly corner: string | null;
  readonly flipped: boolean;
}

export interface OverlaySnapshot {
  readonly id: string;
  readonly pluginId: string;
  readonly kind: 'popup' | 'modal' | 'panel' | 'inline-settings';
  readonly surfaceMode: 'popup' | 'modal' | 'panel' | 'inline-settings';
  readonly role: string | null;
  readonly title: string;
  readonly attributionText: string;
  readonly placement: OverlayPlacementSnapshot | null;
  readonly locale: string;
  readonly localeSwitch: LocaleSwitchSnapshot | null;
  readonly hasCanvasBody: boolean;
  readonly nodeIds: readonly string[];
  readonly focusedNodeId: string | null;
  readonly hasStyleElement: boolean;
  readonly borderRadius: string | null;
  readonly open: boolean;
}

export type OverlayTargetSelector =
  | string
  | {
      readonly nodeId?: string;
      readonly itemId?: string;
      readonly actionId?: string;
      readonly optionValue?: string;
      readonly listShowMore?: boolean;
      readonly headerControl?: 'locale-ko' | 'locale-en' | 'close';
    };

export interface OverlayNodeSnapshot {
  readonly exists: boolean;
  readonly tagName: string | null;
  readonly role: string | null;
  readonly textContent: string;
  readonly value: string | null;
  readonly checked: boolean | null;
  readonly disabled: boolean;
  readonly hidden: boolean;
  readonly placeholder: string | null;
  readonly title: string | null;
  readonly tabIndex: number | null;
  readonly variant: string | null;
  readonly focused: boolean;
  readonly aria: Readonly<Record<string, string | null>>;
}

export interface HarnessEventSpec {
  readonly type:
    | 'click'
    | 'input'
    | 'change'
    | 'keydown'
    | 'keyup'
    | 'focus'
    | 'blur'
    | 'compositionstart'
    | 'compositionend'
    | 'pointerdown'
    | 'mouseenter'
    | 'mouseleave';
  readonly value?: unknown;
  readonly key?: string;
  readonly keyCode?: number;
  readonly isComposing?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly trusted?: boolean;
}

export interface MountedArtifactSummary {
  readonly pluginId: string;
  readonly ownerNodeCount: number;
  readonly slotCount: number;
  readonly overlayCount: number;
  readonly toastCount: number;
  readonly dialogCount: number;
  readonly statusItemCount: number;
  readonly sectionActionCount: number;
  readonly settingsPageCount: number;
  readonly styleCount: number;
  readonly sharedStyleCount: number;
  readonly activeObserverCount: number;
  readonly activeListenerCount: number;
  readonly activeTimerCount: number;
}

export interface SettingsUiStateSnapshot {
  readonly isOpen: boolean;
  readonly activePluginPageKey: string | null;
  readonly activeNativeTabLabel: string | null;
  readonly nativePanelVisible: boolean;
  readonly inlineOverlayId: string | null;
}

export interface TestHarnessSnapshotApiV1 {
  readonly testHarnessVersion: 1;
  getToasts(filter?: { pluginId?: string; variant?: ToastSnapshot['variant'] }): readonly ToastSnapshot[];
  getDialogs(filter?: { pluginId?: string; mode?: 'confirm' | 'prompt' }): readonly DialogSnapshot[];
  getOverlays(filter?: { pluginId?: string; kind?: OverlaySnapshot['kind'] }): readonly OverlaySnapshot[];
  getOverlayState(overlayId: string): Record<string, unknown> | null;
  getOverlayNode(overlayId: string, target: OverlayTargetSelector): OverlayNodeSnapshot | null;
  getOverlayPlacement(overlayId: string): OverlayPlacementSnapshot | null;
  repositionOverlay(overlayId: string): OverlayPlacementSnapshot | null;
  getOverlayStyleText(overlayId: string): string | null;
  getTargetViewportBox(
    scope:
      | { readonly kind: 'toast-close' | 'toast-action'; readonly toastId: string }
      | { readonly kind: 'dialog-confirm' | 'dialog-cancel' | 'dialog-input'; readonly dialogId: string }
      | { readonly kind: 'overlay'; readonly overlayId: string; readonly target: OverlayTargetSelector }
      | { readonly kind: 'fallback-status-item'; readonly pluginId: string; readonly itemId: string }
  ): { x: number; y: number; width: number; height: number } | null;
  getStatusItems(filter?: { pluginId?: string }): readonly Record<string, unknown>[];
  invokeStatusItem(pluginId: string, itemId: string, clickEv?: Partial<StatusItemClickEvent>): { ok: boolean; reason: string | null };
  getSectionActions(filter?: { pluginId?: string; target?: string }): readonly Record<string, unknown>[];
  invokeSectionAction(pluginId: string, actionId: string, clickEv?: Partial<SectionActionClickEvent>): { ok: boolean; reason: string | null };
  getSettingsPages(filter?: { pluginId?: string }): readonly Record<string, unknown>[];
  openSettingsPage(pluginId: string, pageId: string): { ok: boolean; reason: string | null; overlayId?: string | null };
  getSettingsUiState(): SettingsUiStateSnapshot | null;
  getCommands(filter?: { pluginId?: string }): readonly { pluginId: string; actionId: string; label: string; runnable: boolean }[];
  invokeCommand(
    pluginId: string,
    actionId: string,
    ...args: unknown[]
  ): { ok: boolean; reason: string | null; error?: string; result?: unknown };
  getHostLocale(): string;
  setLocale(locale: string, opts?: { persist?: boolean }): string;
  getErrors(filter?: { pluginId?: string }): readonly { pluginId: string; detail: string }[];
  getMountedArtifactSummary(pluginId: string): MountedArtifactSummary;
  emitHostEvent(topic: string, payload?: unknown): number;
  emitUpdateStatus(pluginId: string, status: Partial<PluginUpdateStatus>): number;
  disposePlugin(pluginId: string): boolean;
}

export interface TestHarnessDomActionsV1 extends TestHarnessSnapshotApiV1 {
  dismissToast(toastId: string, opts?: { trusted?: boolean }): boolean;
  triggerToastAction(toastId: string, opts?: { trusted?: boolean }): { ok: boolean; reason: string | null };
  respondDialog(
    dialogId: string,
    response: { action: 'confirm' | 'cancel' | 'escape'; value?: string; trusted?: boolean }
  ): { ok: boolean; reason: string | null };
  triggerOverlayNode(
    overlayId: string,
    target: OverlayTargetSelector,
    eventSpec: HarnessEventSpec
  ): { ok: boolean; reason: string | null };
  closeOverlay(overlayId: string, opts?: { trusted?: boolean }): boolean;
  getOverlayCanvas(overlayId: string): Element | null;
  markHostIgnored(el: Element): Element;
  markSiblingAddonFixture(el: Element, pluginId: string, slotId: string): Element;
}

export interface TestHostHandle extends TestHarnessDomActionsV1 {
  readonly surface: SurfaceKind;
  /** @deprecated Prefer `TestHarnessV1` snapshot and action helpers. */
  readonly kernel: Record<string, unknown>;
  /** @deprecated Prefer `TestHarnessV1` snapshot and action helpers. */
  readonly doc: Record<string, unknown>;
  /** @deprecated Prefer `TestHarnessV1` snapshot and action helpers. */
  readonly win: Record<string, unknown>;
  mountPlugin(manifest: AddonManifestV4, setupFn: (ctx: AddonContextV3) => unknown): Promise<AddonContextV3>;
  mountPlugin(
    manifest: AddonManifestV4,
    bundle:
      | {
          modules?: Map<string, unknown> | Record<string, unknown>;
          files?: Map<string, unknown> | Record<string, unknown>;
          entryKey?: string;
        }
      | Map<string, unknown>
      | Record<string, unknown>
  ): Promise<MountedBundleResult>;
  mountPluginDir(pluginDir: string, opts?: { manifest?: string }): Promise<MountedPluginDirResult>;
  setViewport(width: number, height: number): void;
  dispose(): void;
}

export const TEST_HARNESS_VERSION: 1;
export function createKernelTestHarness(kernel: Record<string, unknown>, hostToken: string): TestHarnessSnapshotApiV1;

export const TEST_HOST_SURFACE: Readonly<{
  readonly DESKTOP: 'desktop';
  readonly REMOTE_WEB: 'remote-web';
}>;

export const TEST_HOST_ERROR: Readonly<{
  readonly CONFIG_SCOPE_READ_ONLY: 'ERR_CONFIG_SCOPE_READ_ONLY';
  readonly CONFIG_ACTION_NOT_SUPPORTED: 'ERR_CONFIG_ACTION_NOT_SUPPORTED';
  readonly CONFIG_ACTION_FAILED: 'ERR_CONFIG_ACTION_FAILED';
  readonly CONFIG_SCOPE_NOT_FOUND: 'ERR_CONFIG_SCOPE_NOT_FOUND';
  readonly CONFIG_INVALID_JSON: 'ERR_CONFIG_INVALID_JSON';
  readonly CONFIG_MUST_BE_OBJECT: 'ERR_CONFIG_MUST_BE_OBJECT';
  readonly CONFIG_UNSAFE_PROTO_KEY: 'ERR_CONFIG_UNSAFE_PROTO_KEY';
  readonly CONFIG_CAS_CONFLICT: 'ERR_CONFIG_CAS_CONFLICT';
  readonly CONFIG_NO_BACKUPS_AVAILABLE: 'ERR_CONFIG_NO_BACKUPS_AVAILABLE';
  readonly CONFIG_BACKUP_NOT_FOUND: 'ERR_CONFIG_BACKUP_NOT_FOUND';
  readonly INVALID_SERVER_NAME: 'ERR_INVALID_SERVER_NAME';
  readonly HOST_REFRESH_REQUEST_FAILED: 'ERR_HOST_REFRESH_REQUEST_FAILED';
  readonly SETTINGS_INVALID_JSON: 'ERR_SETTINGS_INVALID_JSON';
  readonly SETTINGS_MUST_BE_OBJECT: 'ERR_SETTINGS_MUST_BE_OBJECT';
  readonly SETTINGS_PLAINTEXT_SECRET_FORBIDDEN: 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN';
  readonly SECRETS_NOT_DECLARED: 'ERR_SECRETS_NOT_DECLARED';
  readonly SECRETS_MAX_KEYS_EXCEEDED: 'ERR_SECRETS_MAX_KEYS_EXCEEDED';
  readonly SECRETS_QUOTA_EXCEEDED: 'ERR_SECRETS_QUOTA_EXCEEDED';
  readonly SECRETS_READ_NOT_ALLOWED: 'ERR_SECRETS_READ_NOT_ALLOWED';
  readonly TEST_HOST_NET_HANDLER_NOT_CONFIGURED: 'ERR_TEST_HOST_NET_HANDLER_NOT_CONFIGURED';
  readonly REMOTE_HOST_NOT_CONNECTED: 'ERR_REMOTE_HOST_NOT_CONNECTED';
  readonly PORT_LEASE_NOT_FOUND: 'ERR_PORT_LEASE_NOT_FOUND';
  readonly PORT_MUTATION_DESKTOP_ONLY: 'ERR_PORT_MUTATION_DESKTOP_ONLY';
  readonly PORT_ALLOC_TRUSTED_REQUIRED: 'ERR_PORT_ALLOC_TRUSTED_REQUIRED';
  readonly ALREADY_UP_TO_DATE: 'ERR_ALREADY_UP_TO_DATE';
  readonly UPDATE_CHECK_FAILED: 'ERR_UPDATE_CHECK_FAILED';
  readonly STAGE_HANDLE_FAILED: 'ERR_STAGE_HANDLE_FAILED';
  readonly PLUGIN_EXEC: 'ERR_PLUGIN_EXEC';
  readonly AMBIGUOUS_MANIFEST: 'ERR_AMBIGUOUS_MANIFEST';
  readonly MANIFEST_FILE_NOT_FOUND: 'ERR_MANIFEST_FILE_NOT_FOUND';
  readonly MANIFEST_SCHEMA_INVALID: 'ERR_MANIFEST_SCHEMA_INVALID';
  readonly MISSING_RENDERER_ENTRY: 'ERR_MISSING_RENDERER_ENTRY';
  readonly INVALID_MANIFEST_PATH: 'ERR_INVALID_MANIFEST_PATH';
  readonly DYNAMIC_SOURCE_EXECUTION_FORBIDDEN: 'ERR_DYNAMIC_SOURCE_EXECUTION_FORBIDDEN';
  readonly HOST_DISPOSED: 'ERR_TEST_HOST_DISPOSED';
  readonly MANIFEST_BUNDLE_INTEGRITY_MISMATCH: 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH';
}>;

export function createTestHost(opts?: TestHostOptions): TestHostHandle;
