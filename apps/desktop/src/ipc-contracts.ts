import type {
  AgentActivity,
  AppConfig,
  ConfigPatch,
  ConnectionState,
  DetectedOpenCodeInstall,
  MappedSessionUpdate,
  PendingPermission,
  TriageResult,
  WidgetMessage,
} from "@tux-select/core";
import type {
  LinuxEnvironment,
  LogicalPoint,
  LogicalRect,
} from "@tux-select/platform-linux";

export interface OpenCodeModelOption {
  id: string;
  modelID?: string;
  providerID: string;
  name: string;
  enabled?: boolean;
  variants?: Array<{ id?: string; name?: string }>;
}

export interface OpenCodeAgentOption {
  id: string;
  name: string;
  description?: string;
  mode?: "subagent" | "primary" | "all";
  hidden?: boolean;
}

export interface OverlayThemeState {
  mode: "system" | "dark" | "light";
  resolved: "dark" | "light";
  glassOpacity: number;
}

export interface OverlayVoiceState {
  enabled: boolean;
  autoListenAfterSelection: boolean;
  sttConfigured: boolean;
}

export interface OverlayInitPayload {
  mode: "select" | "widget";
  windowMode?: "shaped" | "compact";
  /** When true, switches view mode while preserving active widget conversation state. */
  preserveSession?: boolean;
  workArea: LogicalRect;
  language: string;
  theme: OverlayThemeState;
  voice: OverlayVoiceState;
  frozenFrameDataUrl?: string | null;
  selectionRect?: LogicalRect;
  cropDataUrl?: string | null;
  messages?: WidgetMessage[];
  triage?: TriageResult | null;
  activity?: AgentActivity;
  pendingPermission?: PendingPermission | null;
  cursor?: LogicalPoint;
  initialDraft?: string;
}

export type SessionUiUpdate =
  | MappedSessionUpdate
  | { type: "crop_ready"; cropDataUrl: string }
  | { type: "triage_result"; triage: TriageResult }
  | { type: "messages_reset"; messages: WidgetMessage[] }
  | { type: "user_message"; message: WidgetMessage }
  | { type: "auto_listen"; active: boolean }
  | { type: "permission_resolved"; permissionId: string }
  | { type: "error"; message: string };

export interface TuxSelectBridge {
  // Overlay & Window
  getInitialPayload(): Promise<OverlayInitPayload | null>;
  onOverlayInit(cb: (payload: OverlayInitPayload) => void): () => void;
  regionSelected(rect: LogicalRect): Promise<void>;
  typeToSkip(initialText: string, cursor?: LogicalPoint): Promise<void>;
  updateShape(rect: LogicalRect): void;
  beginDrag(): void;
  endDrag(rect: LogicalRect): void;
  dismiss(): void;
  openSettings(): Promise<void> | void;

  // Session & Agent
  onSessionUpdate(cb: (update: SessionUiUpdate) => void): () => void;
  sendMessage(text: string): Promise<void>;
  replyPermission(
    permissionId: string,
    decision: "allow" | "deny",
  ): Promise<void>;
  handoffToOpenCode(): Promise<void>;
  copyText(text: string): Promise<void> | void;

  // Voice
  transcribeAudio(
    audioBytes: Uint8Array,
    mimeType: string,
  ): Promise<{ text: string }>;
  cancelAutoListen(): Promise<void> | void;

  // Settings & Onboarding
  getConfig(): Promise<AppConfig>;
  updateConfig(patch: ConfigPatch): Promise<AppConfig>;
  hasSttApiKey(): Promise<boolean>;
  setSttApiKey(key: string | null): Promise<void>;
  getOpenCodeStatus(): Promise<ConnectionState>;
  listModels(): Promise<OpenCodeModelOption[]>;
  listAgents(): Promise<OpenCodeAgentOption[]>;
  getDetectedInstall(): Promise<DetectedOpenCodeInstall>;
  getLinuxEnv(): Promise<LinuxEnvironment>;
  testSttConnection(): Promise<{ ok: boolean; error?: string }>;
  completeOnboarding(): Promise<void>;
  requestWaylandCapturePermission(): Promise<{ ok: boolean; error?: string }>;
}

export const IPC_CHANNELS = {
  overlayGetInitialPayload: "tux:overlay:get-initial-payload",
  overlayInit: "tux:overlay:init",
  overlayRegionSelected: "tux:overlay:region-selected",
  overlayTypeToSkip: "tux:overlay:type-to-skip",
  overlayUpdateShape: "tux:overlay:update-shape",
  overlayBeginDrag: "tux:overlay:begin-drag",
  overlayEndDrag: "tux:overlay:end-drag",
  overlayDismiss: "tux:overlay:dismiss",
  appOpenSettings: "tux:app:open-settings",
  appCopyText: "tux:app:copy-text",
  sessionUpdate: "tux:session:update",
  sessionSendMessage: "tux:session:send-message",
  sessionReplyPermission: "tux:session:reply-permission",
  sessionHandoff: "tux:session:handoff",
  voiceTranscribe: "tux:voice:transcribe",
  voiceCancelAutoListen: "tux:voice:cancel-auto-listen",
  voiceHasApiKey: "tux:voice:has-api-key",
  voiceSetApiKey: "tux:voice:set-api-key",
  voiceTestStt: "tux:voice:test-stt",
  configGet: "tux:config:get",
  configUpdate: "tux:config:update",
  opencodeStatus: "tux:opencode:status",
  opencodeListModels: "tux:opencode:list-models",
  opencodeListAgents: "tux:opencode:list-agents",
  opencodeDetectedInstall: "tux:opencode:detected-install",
  envLinux: "tux:env:linux",
  onboardingComplete: "tux:onboarding:complete",
  captureRequestWaylandPermission: "tux:capture:request-wayland-permission",
} as const;
