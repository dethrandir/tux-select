import {
  type AppConfig,
  type ConfigPatch,
  type DetectedOpenCodeInstall,
  finalizeAutoListen,
  type HandoffPlan,
  type MappedSessionUpdate,
  type OpenCodeBridge,
  parseTriageResponse,
  resolveAppLanguage,
  resolveSelectionVoiceAction,
  type ResolveHandoffPlanInput,
  type WidgetMessage,
} from "@tux-select/core";
import type {
  CaptureFrame,
  LogicalPoint,
  LogicalRect,
  ScreenCaptureProvider,
} from "@tux-select/platform-linux";
import type {
  OverlayInitPayload,
  OverlayThemeState,
  OverlayVoiceState,
  SessionUiUpdate,
} from "./ipc-contracts.js";

export interface OverlayWindowAdapter {
  isOpen(): boolean;
  open(payload: OverlayInitPayload): Promise<void> | void;
  sendInit(payload: OverlayInitPayload): void;
  sendSessionUpdate(update: SessionUiUpdate): void;
  close(): void;
  updateShape(rect: LogicalRect): void;
  beginDrag(): void;
  endDrag(rect: LogicalRect): void;
  getWorkArea(): LogicalRect;
  getWindowMode?(): "shaped" | "compact";
  getScaleFactor(): number;
  getResolvedTheme(mode: "system" | "dark" | "light"): "dark" | "light";
  hideForCapture?(): Promise<void> | void;
  showAfterCapture?(): Promise<void> | void;
  alignCapturedFrame?(
    frame: CaptureFrame,
  ):
    | Promise<{ frame: CaptureFrame; workArea: LogicalRect }>
    | { frame: CaptureFrame; workArea: LogicalRect };
}

export interface OverlayControllerDeps {
  bridge: Pick<
    OpenCodeBridge,
    | "startTriageSession"
    | "startDirectSession"
    | "unlockTriageSession"
    | "sendFollowUp"
    | "interrupt"
    | "replyPermission"
    | "getSessionMessages"
    | "subscribeSession"
  >;
  configStore: {
    load(): Promise<AppConfig>;
    save(patch: ConfigPatch): Promise<AppConfig>;
  };
  captureProvider: ScreenCaptureProvider;
  cropRegion: (
    frame: CaptureFrame,
    rect: LogicalRect,
  ) => Promise<Buffer> | Buffer;
  handoff: {
    detect: () => Promise<DetectedOpenCodeInstall>;
    resolvePlan: (input: ResolveHandoffPlanInput) => HandoffPlan;
    launch: (plan: HandoffPlan) => void;
  };
  stt: {
    hasApiKey: () => Promise<boolean>;
    getApiKey: () => Promise<string | null>;
    transcribe: (opts: {
      baseUrl: string;
      model: string;
      apiKey?: string;
      language?: string;
      audio: Uint8Array;
      mimeType: string;
    }) => Promise<{ text: string }>;
  };
  window: OverlayWindowAdapter;
  onStateChange?: (state: { lastSessionId: string | null }) => void;
  onOpenSettings?: () => void;
  copyText?: (text: string) => Promise<void> | void;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isSttConfigured(config: AppConfig): boolean {
  return config.voice.baseUrl.trim().length > 0 && config.voice.model.trim().length > 0;
}

/**
 * Coordinates the single-shortcut overlay lifecycle: screen freeze/capture,
 * region selection, voice auto-listen vs. visual triage, follow-up turns,
 * OpenCode handoff, and session reopen/dismissal.
 */
export class OverlayController {
  private readonly deps: OverlayControllerDeps;

  private latestInitPayload: OverlayInitPayload | null = null;
  private currentFrame: CaptureFrame | null = null;
  private pendingPngBase64: string | null = null;
  private activeSessionId: string | null = null;
  private lastSessionId: string | null = null;
  private unsubscribeSession: (() => void) | null = null;
  private inTriageTurn = false;
  private triageUnlockPending = false;
  private triageTextBuffer = "";
  private autoListenPending = false;
  private overlayMode: "closed" | "select" | "widget" = "closed";
  private capturingForExistingWidget = false;
  private operationGeneration = 0;

  constructor(deps: OverlayControllerDeps) {
    this.deps = deps;
  }

  getInitialPayload(): OverlayInitPayload | null {
    return this.latestInitPayload;
  }

  getLastSessionId(): string | null {
    return this.lastSessionId;
  }

  getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  private buildThemeState(config: AppConfig): OverlayThemeState {
    return {
      mode: config.theme.mode,
      resolved: this.deps.window.getResolvedTheme(config.theme.mode),
      glassOpacity: config.theme.glassOpacity,
    };
  }

  private buildVoiceState(config: AppConfig): OverlayVoiceState {
    return {
      enabled: config.voice.enabled,
      autoListenAfterSelection: config.voice.autoListenAfterSelection,
      sttConfigured: isSttConfigured(config),
    };
  }

  private stopSessionSubscription(): void {
    if (this.unsubscribeSession) {
      this.unsubscribeSession();
      this.unsubscribeSession = null;
    }
  }

  private resetTransientSessionState(options: {
    interruptActive: boolean;
    closeWindow: boolean;
  }): void {
    this.operationGeneration += 1;
    this.stopSessionSubscription();

    const activeId = this.activeSessionId;
    if (activeId) {
      this.lastSessionId = activeId;
      this.deps.onStateChange?.({ lastSessionId: this.lastSessionId });
      if (options.interruptActive) {
        void this.deps.bridge.interrupt(activeId).catch(() => {});
      }
    }

    this.activeSessionId = null;
    this.currentFrame = null;
    this.pendingPngBase64 = null;
    this.inTriageTurn = false;
    this.triageUnlockPending = false;
    this.triageTextBuffer = "";
    this.autoListenPending = false;
    this.capturingForExistingWidget = false;
    this.overlayMode = "closed";
    this.latestInitPayload = null;

    if (options.closeWindow && this.deps.window.isOpen()) {
      this.deps.window.close();
    }
  }

  private async captureScreen(config: AppConfig): Promise<CaptureFrame> {
    const frame = await this.deps.captureProvider.captureActiveMonitor({
      scaleFactor: this.deps.window.getScaleFactor(),
      restoreToken: config.capture.restoreToken,
    });

    if (
      frame.newRestoreToken &&
      frame.newRestoreToken !== config.capture.restoreToken
    ) {
      await this.deps.configStore
        .save({ capture: { restoreToken: frame.newRestoreToken } })
        .catch(() => {});
    }

    return frame;
  }

  private handleSessionEvent(
    sessionId: string | null,
    gen: number,
    update: MappedSessionUpdate,
  ): void {
    if (gen !== this.operationGeneration) {
      return;
    }
    if (sessionId !== null && this.activeSessionId !== sessionId) {
      return;
    }

    if (this.inTriageTurn) {
      if (update.type === "text_delta") {
        this.triageTextBuffer += update.delta;
        return;
      }

      if (update.type === "text_ended") {
        const raw = update.text || this.triageTextBuffer;
        this.inTriageTurn = false;
        this.triageTextBuffer = "";
        const triage = parseTriageResponse(raw);
        this.deps.window.sendSessionUpdate({
          type: "triage_result",
          triage,
        });
        return;
      }

      if (
        update.type === "activity" &&
        (update.activity.phase === "idle" ||
          update.activity.phase === "error")
      ) {
        const raw = this.triageTextBuffer;
        this.inTriageTurn = false;
        this.triageTextBuffer = "";
        if (raw.trim().length > 0) {
          const triage = parseTriageResponse(raw);
          this.deps.window.sendSessionUpdate({
            type: "triage_result",
            triage,
          });
        }
      }
    }

    if (
      this.triageUnlockPending &&
      update.type === "activity" &&
      (update.activity.phase === "idle" || update.activity.phase === "error")
    ) {
      const unlockTarget = sessionId ?? this.activeSessionId;
      if (unlockTarget) {
        this.triageUnlockPending = false;
        void this.deps.bridge.unlockTriageSession(unlockTarget).catch(() => {});
      }
    }

    this.deps.window.sendSessionUpdate(update);
  }

  private subscribeToSession(sessionId: string, gen: number): void {
    this.stopSessionSubscription();

    this.unsubscribeSession = this.deps.bridge.subscribeSession(
      sessionId,
      (update: MappedSessionUpdate) => {
        this.handleSessionEvent(sessionId, gen, update);
      },
    );
  }

  private async startTriageWithPng(
    pngBase64: string,
    config: AppConfig,
    gen: number,
  ): Promise<void> {
    if (gen !== this.operationGeneration) {
      return;
    }

    this.stopSessionSubscription();
    this.inTriageTurn = true;
    this.triageUnlockPending = true;
    this.triageTextBuffer = "";
    this.deps.window.sendSessionUpdate({
      type: "activity",
      activity: { phase: "connecting" },
    });

    let activeSubscribedSessionId: string | null = null;

    try {
      const { sessionId, unsubscribe } =
        await this.deps.bridge.startTriageSession({
          pngBase64,
          config,
          onUpdate: (update) => {
            this.handleSessionEvent(activeSubscribedSessionId, gen, update);
          },
        });
      activeSubscribedSessionId = sessionId;
      if (gen !== this.operationGeneration) {
        unsubscribe?.();
        void this.deps.bridge.interrupt(sessionId).catch(() => {});
        return;
      }
      this.pendingPngBase64 = null;
      this.activeSessionId = sessionId;
      this.lastSessionId = sessionId;
      this.deps.onStateChange?.({ lastSessionId: this.lastSessionId });
      if (unsubscribe) {
        this.unsubscribeSession = unsubscribe;
      } else {
        this.subscribeToSession(sessionId, gen);
      }
      if (!this.inTriageTurn && this.triageUnlockPending) {
        this.triageUnlockPending = false;
        void this.deps.bridge.unlockTriageSession(sessionId).catch(() => {});
      }
    } catch (error) {
      if (gen !== this.operationGeneration) {
        return;
      }
      this.inTriageTurn = false;
      this.triageUnlockPending = false;
      const message = getErrorMessage(error);
      this.deps.window.sendSessionUpdate({ type: "error", message });
      this.deps.window.sendSessionUpdate({
        type: "activity",
        activity: { phase: "error", detail: message },
      });
    }
  }

  /**
   * Triggers region selection. If the floating widget is already open, preserves
   * the active session and captures a fresh screenshot to attach to the existing
   * conversation instead of resetting it.
   */
  async trigger(prepareDisplay?: () => void): Promise<void> {
    const attachToExistingWidget =
      this.deps.window.isOpen() && this.overlayMode === "widget";

    if (attachToExistingWidget) {
      this.capturingForExistingWidget = true;
      this.overlayMode = "select";
      this.currentFrame = null;
      const gen = this.operationGeneration;
      const config = await this.deps.configStore.load();
      if (gen !== this.operationGeneration) {
        return;
      }

      let capturedRawFrame: CaptureFrame | null = null;
      let frozenFrameDataUrl: string | null = null;
      const deferFrameAlignment = Boolean(this.deps.window.alignCapturedFrame);

      if (config.capture.freezeOnTrigger) {
        await this.deps.window.hideForCapture?.();
        if (gen !== this.operationGeneration) {
          return;
        }
      }
      prepareDisplay?.();
      if (config.capture.freezeOnTrigger) {
        try {
          const frame = await this.captureScreen(config);
          if (gen !== this.operationGeneration) {
            return;
          }
          capturedRawFrame = frame;
          this.currentFrame = frame;
          if (!deferFrameAlignment) {
            frozenFrameDataUrl = `data:image/png;base64,${frame.pngBuffer.toString("base64")}`;
          }
        } catch {
          if (gen !== this.operationGeneration) {
            return;
          }
          capturedRawFrame = null;
          this.currentFrame = null;
          frozenFrameDataUrl = null;
        }
      }

      if (gen !== this.operationGeneration) {
        return;
      }

      const payload: OverlayInitPayload = {
        mode: "select",
        windowMode: this.deps.window.getWindowMode?.() ?? "shaped",
        preserveSession: true,
        workArea: this.deps.window.getWorkArea(),
        language: resolveAppLanguage(config.language),
        theme: this.buildThemeState(config),
        voice: this.buildVoiceState(config),
        frozenFrameDataUrl,
      };

      this.latestInitPayload = payload;
      await this.deps.window.open(payload);
      if (gen !== this.operationGeneration) {
        return;
      }

      if (capturedRawFrame && this.deps.window.alignCapturedFrame) {
        const aligned = await this.deps.window.alignCapturedFrame(
          capturedRawFrame,
        );
        if (gen !== this.operationGeneration) {
          return;
        }
        this.currentFrame = aligned.frame;
        const updatedPayload: OverlayInitPayload = {
          ...payload,
          workArea: aligned.workArea,
          frozenFrameDataUrl: `data:image/png;base64,${aligned.frame.pngBuffer.toString("base64")}`,
        };
        this.latestInitPayload = updatedPayload;
        this.deps.window.sendInit(updatedPayload);
      }
      return;
    }

    this.resetTransientSessionState({
      interruptActive: Boolean(this.activeSessionId),
      closeWindow: this.deps.window.isOpen(),
    });
    this.overlayMode = "select";
    const gen = this.operationGeneration;

    const config = await this.deps.configStore.load();
    if (gen !== this.operationGeneration) {
      return;
    }

    prepareDisplay?.();
    let capturedRawFrame: CaptureFrame | null = null;
    let frozenFrameDataUrl: string | null = null;
    const deferFrameAlignment = Boolean(this.deps.window.alignCapturedFrame);

    if (config.capture.freezeOnTrigger) {
      try {
        const frame = await this.captureScreen(config);
        if (gen !== this.operationGeneration) {
          return;
        }
        capturedRawFrame = frame;
        this.currentFrame = frame;
        if (!deferFrameAlignment) {
          frozenFrameDataUrl = `data:image/png;base64,${frame.pngBuffer.toString("base64")}`;
        }
      } catch {
        if (gen !== this.operationGeneration) {
          return;
        }
        capturedRawFrame = null;
        this.currentFrame = null;
        frozenFrameDataUrl = null;
      }
    }

    if (gen !== this.operationGeneration) {
      return;
    }

    const payload: OverlayInitPayload = {
      mode: "select",
      windowMode: this.deps.window.getWindowMode?.() ?? "shaped",
      workArea: this.deps.window.getWorkArea(),
      language: resolveAppLanguage(config.language),
      theme: this.buildThemeState(config),
      voice: this.buildVoiceState(config),
      frozenFrameDataUrl,
    };

    this.latestInitPayload = payload;
    await this.deps.window.open(payload);
    if (gen !== this.operationGeneration) {
      if (this.deps.window.isOpen()) {
        this.deps.window.close();
      }
      return;
    }

    if (capturedRawFrame && this.deps.window.alignCapturedFrame) {
      const aligned = await this.deps.window.alignCapturedFrame(
        capturedRawFrame,
      );
      if (gen !== this.operationGeneration) {
        return;
      }
      this.currentFrame = aligned.frame;
      const updatedPayload: OverlayInitPayload = {
        ...payload,
        workArea: aligned.workArea,
        frozenFrameDataUrl: `data:image/png;base64,${aligned.frame.pngBuffer.toString("base64")}`,
      };
      this.latestInitPayload = updatedPayload;
      this.deps.window.sendInit(updatedPayload);
    }
  }

  /** Handles completion of a drag-selected screen region. */
  async regionSelected(rect: LogicalRect): Promise<void> {
    const attachingToExisting = this.capturingForExistingWidget;
    this.capturingForExistingWidget = false;
    this.overlayMode = "widget";

    const gen = this.operationGeneration;
    const config = await this.deps.configStore.load();
    if (gen !== this.operationGeneration) {
      return;
    }

    try {
      let frame = this.currentFrame;
      if (!frame) {
        await this.deps.window.hideForCapture?.();
        if (gen !== this.operationGeneration) {
          return;
        }
        try {
          frame = await this.captureScreen(config);
        } finally {
          if (gen === this.operationGeneration) {
            await this.deps.window.showAfterCapture?.();
          }
        }
        if (gen !== this.operationGeneration) {
          return;
        }
        this.currentFrame = frame;
      }

      const croppedBuffer = await this.deps.cropRegion(frame, rect);
      if (gen !== this.operationGeneration) {
        return;
      }
      const pngBase64 = croppedBuffer.toString("base64");
      this.pendingPngBase64 = pngBase64;
      this.currentFrame = null;

      this.deps.window.sendSessionUpdate({
        type: "crop_ready",
        cropDataUrl: `data:image/png;base64,${pngBase64}`,
      });

      const voiceAction = resolveSelectionVoiceAction({
        autoListenAfterSelection:
          config.voice.enabled && config.voice.autoListenAfterSelection,
        sttConfigured: isSttConfigured(config),
      });

      if (voiceAction === "auto_listen") {
        this.autoListenPending = true;
        this.deps.window.sendSessionUpdate({
          type: "activity",
          activity: { phase: "idle" },
        });
        this.deps.window.sendSessionUpdate({
          type: "auto_listen",
          active: true,
        });
        return;
      }

      // When adding a screenshot to an already-open widget, keep the existing
      // conversation intact and attach the PNG to the user's next message.
      if (attachingToExisting) {
        return;
      }

      await this.startTriageWithPng(pngBase64, config, gen);
    } catch (error) {
      if (gen !== this.operationGeneration) {
        return;
      }
      const message = getErrorMessage(error);
      this.deps.window.sendSessionUpdate({ type: "error", message });
      this.deps.window.sendSessionUpdate({
        type: "activity",
        activity: { phase: "error", detail: message },
      });
    }
  }

  /** Switches from selection overlay directly into text-prompt widget mode. */
  async typeToSkip(initialText: string, cursor?: LogicalPoint): Promise<void> {
    const attachingToExisting = this.capturingForExistingWidget;
    this.capturingForExistingWidget = false;
    this.overlayMode = "widget";
    this.currentFrame = null;

    if (attachingToExisting) {
      return;
    }

    this.pendingPngBase64 = null;
    this.autoListenPending = false;
    this.inTriageTurn = false;
    this.triageUnlockPending = false;
    this.triageTextBuffer = "";

    if (this.latestInitPayload) {
      this.latestInitPayload = {
        ...this.latestInitPayload,
        mode: "widget",
        frozenFrameDataUrl: null,
        initialDraft: initialText,
        cursor,
      };
    }
  }

  /** Submits a user message (either starting a direct session or a follow-up turn). */
  async sendMessage(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    const gen = this.operationGeneration;

    if (this.autoListenPending) {
      this.autoListenPending = false;
      this.deps.window.sendSessionUpdate({
        type: "auto_listen",
        active: false,
      });
    }

    try {
      if (!this.activeSessionId) {
        const config = await this.deps.configStore.load();
        if (gen !== this.operationGeneration) {
          return;
        }
        this.stopSessionSubscription();
        this.inTriageTurn = false;
        this.triageUnlockPending = false;
        let activeSubscribedSessionId: string | null = null;
        const { sessionId, unsubscribe } =
          await this.deps.bridge.startDirectSession({
            text: trimmed,
            ...(this.pendingPngBase64
              ? { pngBase64: this.pendingPngBase64 }
              : {}),
            config,
            onUpdate: (update) => {
              this.handleSessionEvent(activeSubscribedSessionId, gen, update);
            },
          });
        activeSubscribedSessionId = sessionId;
        if (gen !== this.operationGeneration) {
          unsubscribe?.();
          void this.deps.bridge.interrupt(sessionId).catch(() => {});
          return;
        }
        this.pendingPngBase64 = null;
        this.activeSessionId = sessionId;
        this.lastSessionId = sessionId;
        this.deps.onStateChange?.({ lastSessionId: this.lastSessionId });
        if (unsubscribe) {
          this.unsubscribeSession = unsubscribe;
        } else {
          this.subscribeToSession(sessionId, gen);
        }
        return;
      }

      this.inTriageTurn = false;
      this.triageUnlockPending = false;
      const attachedPng = this.pendingPngBase64 ?? undefined;
      this.pendingPngBase64 = null;
      if (attachedPng) {
        await this.deps.bridge.sendFollowUp(
          this.activeSessionId,
          trimmed,
          attachedPng,
        );
      } else {
        await this.deps.bridge.sendFollowUp(this.activeSessionId, trimmed);
      }
    } catch (error) {
      if (gen !== this.operationGeneration) {
        return;
      }
      const message = getErrorMessage(error);
      this.deps.window.sendSessionUpdate({ type: "error", message });
      this.deps.window.sendSessionUpdate({
        type: "activity",
        activity: { phase: "error", detail: message },
      });
    }
  }

  /** Cancels pending voice auto-listen and falls back to visual triage. */
  async cancelAutoListen(): Promise<void> {
    if (!this.autoListenPending) {
      return;
    }
    const gen = this.operationGeneration;

    this.autoListenPending = false;
    this.deps.window.sendSessionUpdate({
      type: "auto_listen",
      active: false,
    });

    const decision = finalizeAutoListen({ cancelled: true, transcript: "" });
    if (
      decision.action === "fallback_triage" &&
      this.pendingPngBase64 &&
      !this.activeSessionId
    ) {
      const pngBase64 = this.pendingPngBase64;
      const config = await this.deps.configStore.load();
      if (gen !== this.operationGeneration) {
        return;
      }
      await this.startTriageWithPng(pngBase64, config, gen);
    }
  }

  /** Replies to a pending tool permission request. */
  async replyPermission(
    permissionId: string,
    decision: "allow" | "deny",
  ): Promise<void> {
    await this.deps.bridge.replyPermission(
      permissionId,
      decision,
      this.activeSessionId ?? undefined,
    );
    this.deps.window.sendSessionUpdate({
      type: "permission_resolved",
      permissionId,
    });
  }

  /** Transcribes recorded voice audio using the configured OpenAI-compatible STT provider. */
  async transcribeAudio(
    audioBytes: Uint8Array,
    mimeType: string,
  ): Promise<{ text: string }> {
    const gen = this.operationGeneration;
    const config = await this.deps.configStore.load();
    if (gen !== this.operationGeneration) {
      return { text: "" };
    }
    const apiKey = (await this.deps.stt.getApiKey()) ?? undefined;
    if (gen !== this.operationGeneration) {
      return { text: "" };
    }
    const result = await this.deps.stt.transcribe({
      baseUrl: config.voice.baseUrl,
      model: config.voice.model,
      apiKey,
      language: config.voice.language,
      audio: audioBytes,
      mimeType,
    });
    if (gen !== this.operationGeneration) {
      return { text: "" };
    }
    return result;
  }

  /** Hands off the active session to OpenCode CLI/Desktop and immediately dismisses the widget. */
  async handoffToOpenCode(): Promise<void> {
    const sessionId = this.activeSessionId;
    if (!sessionId) {
      this.deps.window.sendSessionUpdate({
        type: "error",
        message: "No active OpenCode session to hand off yet.",
      });
      return;
    }

    const gen = this.operationGeneration;
    try {
      const config = await this.deps.configStore.load();
      if (gen !== this.operationGeneration) {
        return;
      }
      const detected = await this.deps.handoff.detect();
      if (gen !== this.operationGeneration) {
        return;
      }
      const plan = this.deps.handoff.resolvePlan({
        sessionId,
        workspaceDir: config.opencode.workspaceDir,
        preference: config.opencode.handoffTarget,
        terminalOverride: config.opencode.terminalCommand,
        detected,
      });
      await this.deps.bridge.unlockTriageSession(sessionId);
      if (gen !== this.operationGeneration) {
        return;
      }
      this.triageUnlockPending = false;
      this.deps.handoff.launch(plan);
      this.resetTransientSessionState({
        interruptActive: false,
        closeWindow: true,
      });
    } catch (error) {
      if (gen !== this.operationGeneration) {
        return;
      }
      const message = getErrorMessage(error);
      this.deps.window.sendSessionUpdate({ type: "error", message });
    }
  }

  /** Reopens the most recent OpenCode session inside the floating widget. */
  async reopenLastSession(): Promise<void> {
    const targetSessionId = this.lastSessionId;
    if (!targetSessionId) {
      return;
    }

    this.resetTransientSessionState({
      interruptActive: Boolean(this.activeSessionId),
      closeWindow: this.deps.window.isOpen(),
    });
    const gen = this.operationGeneration;

    const config = await this.deps.configStore.load();
    if (gen !== this.operationGeneration) {
      return;
    }

    const messages: WidgetMessage[] =
      await this.deps.bridge.getSessionMessages(targetSessionId);
    if (gen !== this.operationGeneration) {
      return;
    }

    this.activeSessionId = targetSessionId;
    this.lastSessionId = targetSessionId;
    this.inTriageTurn = false;
    this.overlayMode = "widget";

    const payload: OverlayInitPayload = {
      mode: "widget",
      windowMode: this.deps.window.getWindowMode?.() ?? "shaped",
      workArea: this.deps.window.getWorkArea(),
      language: resolveAppLanguage(config.language),
      theme: this.buildThemeState(config),
      voice: this.buildVoiceState(config),
      messages,
      activity: { phase: "idle" },
    };

    this.latestInitPayload = payload;
    this.subscribeToSession(targetSessionId, gen);
    await this.deps.window.open(payload);
    if (gen !== this.operationGeneration && this.deps.window.isOpen()) {
      this.deps.window.close();
    }
  }

  /** Opens the most recent session directly in OpenCode CLI/Desktop from the Tray menu. */
  async openLastInOpenCode(): Promise<void> {
    const targetSessionId = this.lastSessionId;
    if (!targetSessionId) {
      return;
    }

    const config = await this.deps.configStore.load();
    const detected = await this.deps.handoff.detect();
    const plan = this.deps.handoff.resolvePlan({
      sessionId: targetSessionId,
      workspaceDir: config.opencode.workspaceDir,
      preference: config.opencode.handoffTarget,
      terminalOverride: config.opencode.terminalCommand,
      detected,
    });
    await this.deps.bridge.unlockTriageSession(targetSessionId);
    this.deps.handoff.launch(plan);
  }

  /** Dismisses the overlay window, interrupts any active turn, and preserves lastSessionId. */
  dismiss(): void {
    // Pressing Esc while selecting an extra screenshot for an open widget returns
    // cleanly to the existing widget instead of destroying the active session.
    if (this.capturingForExistingWidget && this.deps.window.isOpen()) {
      this.capturingForExistingWidget = false;
      this.overlayMode = "widget";
      this.currentFrame = null;
      if (this.latestInitPayload) {
        const restored: OverlayInitPayload = {
          ...this.latestInitPayload,
          mode: "widget",
          preserveSession: true,
          frozenFrameDataUrl: null,
        };
        this.latestInitPayload = restored;
        this.deps.window.sendInit(restored);
      }
      return;
    }

    this.resetTransientSessionState({
      interruptActive: true,
      closeWindow: true,
    });
  }

  updateShape(rect: LogicalRect): void {
    this.deps.window.updateShape(rect);
  }

  beginDrag(): void {
    this.deps.window.beginDrag();
  }

  endDrag(rect: LogicalRect): void {
    this.deps.window.endDrag(rect);
  }

  openSettings(): void {
    this.deps.onOpenSettings?.();
  }

  copyText(text: string): Promise<void> | void {
    return this.deps.copyText?.(text);
  }
}
