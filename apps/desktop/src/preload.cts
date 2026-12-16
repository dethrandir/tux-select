import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  OverlayInitPayload,
  SessionUiUpdate,
  TuxSelectBridge,
} from "./ipc-contracts.js";

// Keep channel literals inline in this sandboxed CommonJS preload so it only
// requires "electron" at runtime when sandbox: true is enabled.
const CHANNELS = {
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

const bridge: TuxSelectBridge = {
  // Overlay & Window
  getInitialPayload: () => ipcRenderer.invoke(CHANNELS.overlayGetInitialPayload),
  onOverlayInit: (cb) => {
    const listener = (_event: IpcRendererEvent, payload: OverlayInitPayload) => {
      cb(payload);
    };
    ipcRenderer.on(CHANNELS.overlayInit, listener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.overlayInit, listener);
    };
  },
  regionSelected: (rect) =>
    ipcRenderer.invoke(CHANNELS.overlayRegionSelected, rect),
  typeToSkip: (initialText, cursor) =>
    ipcRenderer.invoke(CHANNELS.overlayTypeToSkip, initialText, cursor),
  updateShape: (rect) => ipcRenderer.send(CHANNELS.overlayUpdateShape, rect),
  beginDrag: () => ipcRenderer.send(CHANNELS.overlayBeginDrag),
  endDrag: (rect) => ipcRenderer.send(CHANNELS.overlayEndDrag, rect),
  dismiss: () => ipcRenderer.send(CHANNELS.overlayDismiss),
  openSettings: () => ipcRenderer.invoke(CHANNELS.appOpenSettings),

  // Session & Agent
  onSessionUpdate: (cb) => {
    const listener = (_event: IpcRendererEvent, update: SessionUiUpdate) => {
      cb(update);
    };
    ipcRenderer.on(CHANNELS.sessionUpdate, listener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.sessionUpdate, listener);
    };
  },
  sendMessage: (text) => ipcRenderer.invoke(CHANNELS.sessionSendMessage, text),
  replyPermission: (permissionId, decision) =>
    ipcRenderer.invoke(CHANNELS.sessionReplyPermission, permissionId, decision),
  handoffToOpenCode: () => ipcRenderer.invoke(CHANNELS.sessionHandoff),
  copyText: (text) => ipcRenderer.invoke(CHANNELS.appCopyText, text),

  // Voice
  transcribeAudio: (audioBytes, mimeType) =>
    ipcRenderer.invoke(CHANNELS.voiceTranscribe, audioBytes, mimeType),
  cancelAutoListen: () => ipcRenderer.invoke(CHANNELS.voiceCancelAutoListen),

  // Settings & Onboarding
  getConfig: () => ipcRenderer.invoke(CHANNELS.configGet),
  updateConfig: (patch) => ipcRenderer.invoke(CHANNELS.configUpdate, patch),
  hasSttApiKey: () => ipcRenderer.invoke(CHANNELS.voiceHasApiKey),
  setSttApiKey: (key) => ipcRenderer.invoke(CHANNELS.voiceSetApiKey, key),
  getOpenCodeStatus: () => ipcRenderer.invoke(CHANNELS.opencodeStatus),
  listModels: () => ipcRenderer.invoke(CHANNELS.opencodeListModels),
  listAgents: () => ipcRenderer.invoke(CHANNELS.opencodeListAgents),
  getDetectedInstall: () => ipcRenderer.invoke(CHANNELS.opencodeDetectedInstall),
  getLinuxEnv: () => ipcRenderer.invoke(CHANNELS.envLinux),
  testSttConnection: () => ipcRenderer.invoke(CHANNELS.voiceTestStt),
  completeOnboarding: () => ipcRenderer.invoke(CHANNELS.onboardingComplete),
  requestWaylandCapturePermission: () =>
    ipcRenderer.invoke(CHANNELS.captureRequestWaylandPermission),
};

contextBridge.exposeInMainWorld("tuxSelect", bridge);
