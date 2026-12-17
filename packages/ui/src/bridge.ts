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

declare global {
  interface Window {
    tuxSelect: TuxSelectBridge;
  }
}

/**
 * Returns the Electron preload bridge when running inside the desktop shell,
 * or `null` when previewed standalone in a standard browser.
 */
export function getBridge(): TuxSelectBridge | null {
  if (typeof window === "undefined") {
    return null;
  }
  return (window as { tuxSelect?: TuxSelectBridge }).tuxSelect ?? null;
}
