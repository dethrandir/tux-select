import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createDefaultConfig,
  type AppConfig,
  type ConfigPatch,
  type DetectedOpenCodeInstall,
  type MappedSessionUpdate,
  type WidgetMessage,
} from "@tux-select/core";
import type { CaptureFrame, LogicalRect } from "@tux-select/platform-linux";
import {
  IPC_CHANNELS,
  type OverlayInitPayload,
  type SessionUiUpdate,
  type TuxSelectBridge,
} from "../ipc-contracts.js";
import {
  OverlayController,
  type OverlayControllerDeps,
  type OverlayWindowAdapter,
} from "../overlay-controller.js";

function createTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const base = createDefaultConfig("/home/testuser");
  return {
    ...base,
    ...overrides,
    theme: { ...base.theme, ...overrides.theme },
    capture: { ...base.capture, ...overrides.capture },
    opencode: { ...base.opencode, ...overrides.opencode },
    voice: { ...base.voice, ...overrides.voice },
  };
}

function createFakeFrame(width = 1920, height = 1080): CaptureFrame {
  return {
    pngBuffer: Buffer.from("fake-full-png"),
    width,
    height,
    scaleFactor: 1,
  };
}

interface Harness {
  controller: OverlayController;
  config: AppConfig;
  sentUpdates: SessionUiUpdate[];
  openedPayloads: OverlayInitPayload[];
  stateChanges: Array<{ lastSessionId: string | null }>;
  bridge: {
    startTriageSession: ReturnType<typeof vi.fn>;
    startDirectSession: ReturnType<typeof vi.fn>;
    unlockTriageSession: ReturnType<typeof vi.fn>;
    sendFollowUp: ReturnType<typeof vi.fn>;
    interrupt: ReturnType<typeof vi.fn>;
    replyPermission: ReturnType<typeof vi.fn>;
    getSessionMessages: ReturnType<typeof vi.fn>;
    subscribeSession: ReturnType<typeof vi.fn>;
  };
  captureProvider: {
    captureActiveMonitor: ReturnType<typeof vi.fn>;
  };
  handoff: {
    detect: ReturnType<typeof vi.fn>;
    resolvePlan: ReturnType<typeof vi.fn>;
    launch: ReturnType<typeof vi.fn>;
  };
  windowAdapter: OverlayWindowAdapter & {
    openMock: ReturnType<typeof vi.fn>;
    closeMock: ReturnType<typeof vi.fn>;
  };
  emitSessionEvent: (update: MappedSessionUpdate) => void;
  getUnsubscribeCount: () => number;
}

function createHarness(configOverrides: Partial<AppConfig> = {}): Harness {
  let currentConfig = createTestConfig(configOverrides);
  const sentUpdates: SessionUiUpdate[] = [];
  const openedPayloads: OverlayInitPayload[] = [];
  const stateChanges: Array<{ lastSessionId: string | null }> = [];
  let isWindowOpen = false;
  let subscriber: ((update: MappedSessionUpdate) => void) | null = null;
  let unsubscribeCount = 0;

  const attachSubscriber = (
    onUpdate: (update: MappedSessionUpdate) => void,
  ): (() => void) => {
    subscriber = onUpdate;
    return () => {
      unsubscribeCount += 1;
      if (subscriber === onUpdate) {
        subscriber = null;
      }
    };
  };

  const bridge = {
    startTriageSession: vi.fn(
      async (input?: { onUpdate?: (update: MappedSessionUpdate) => void }) => {
        const unsubscribe = input?.onUpdate
          ? attachSubscriber(input.onUpdate)
          : undefined;
        return {
          sessionId: "sess-triage-1",
          ...(unsubscribe ? { unsubscribe } : {}),
        };
      },
    ),
    startDirectSession: vi.fn(
      async (input?: { onUpdate?: (update: MappedSessionUpdate) => void }) => {
        const unsubscribe = input?.onUpdate
          ? attachSubscriber(input.onUpdate)
          : undefined;
        return {
          sessionId: "sess-direct-1",
          ...(unsubscribe ? { unsubscribe } : {}),
        };
      },
    ),
    unlockTriageSession: vi.fn(async () => {}),
    sendFollowUp: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    replyPermission: vi.fn(async () => {}),
    getSessionMessages: vi.fn(
      async (): Promise<WidgetMessage[]> => [
        { id: "m1", role: "user", text: "Hello", createdAt: 100 },
        { id: "m2", role: "assistant", text: "Hi there!", createdAt: 200 },
      ],
    ),
    subscribeSession: vi.fn(
      (_sessionId: string, onUpdate: (update: MappedSessionUpdate) => void) =>
        attachSubscriber(onUpdate),
    ),
  };

  const captureProvider = {
    captureActiveMonitor: vi.fn(async () => createFakeFrame()),
  };

  const detectedInstall: DetectedOpenCodeInstall = {
    cliPath: "/usr/bin/opencode",
    desktopCommand: null,
    terminalCommand: "/usr/bin/kitty",
    needsChoice: false,
  };

  const handoff = {
    detect: vi.fn(async () => detectedInstall),
    resolvePlan: vi.fn(() => ({
      target: "cli" as const,
      command: "/usr/bin/kitty",
      args: ["/usr/bin/opencode", "--session", "sess-triage-1"],
      cwd: currentConfig.opencode.workspaceDir,
    })),
    launch: vi.fn(),
  };

  const openMock = vi.fn((payload: OverlayInitPayload) => {
    isWindowOpen = true;
    openedPayloads.push(payload);
  });
  const closeMock = vi.fn(() => {
    isWindowOpen = false;
  });

  const windowAdapter: Harness["windowAdapter"] = {
    openMock,
    closeMock,
    isOpen: () => isWindowOpen,
    open: openMock,
    sendInit: vi.fn((payload) => {
      openedPayloads.push(payload);
    }),
    sendSessionUpdate: vi.fn((update) => {
      sentUpdates.push(update);
    }),
    close: closeMock,
    updateShape: vi.fn(),
    beginDrag: vi.fn(),
    endDrag: vi.fn(),
    getWorkArea: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    getScaleFactor: () => 1,
    getResolvedTheme: (mode) => (mode === "light" ? "light" : "dark"),
    hideForCapture: vi.fn(),
    showAfterCapture: vi.fn(),
  };

  const deps: OverlayControllerDeps = {
    bridge,
    configStore: {
      load: vi.fn(async () => currentConfig),
      save: vi.fn(async (patch: ConfigPatch) => {
        currentConfig = {
          ...currentConfig,
          capture: {
            ...currentConfig.capture,
            ...(patch.capture ?? {}),
          },
        } as AppConfig;
        return currentConfig;
      }),
    },
    captureProvider,
    cropRegion: vi.fn(() => Buffer.from("fake-cropped-png")),
    handoff,
    stt: {
      hasApiKey: vi.fn(async () => true),
      getApiKey: vi.fn(async () => "sk-test"),
      transcribe: vi.fn(async () => ({ text: "spoken question" })),
    },
    window: windowAdapter,
    onStateChange: (state) => stateChanges.push(state),
    onOpenSettings: vi.fn(),
    copyText: vi.fn(),
  };

  const controller = new OverlayController(deps);

  return {
    controller,
    config: currentConfig,
    sentUpdates,
    openedPayloads,
    stateChanges,
    bridge,
    captureProvider,
    handoff,
    windowAdapter,
    emitSessionEvent: (update) => {
      subscriber?.(update);
    },
    getUnsubscribeCount: () => unsubscribeCount,
  };
}

describe("OverlayController", () => {
  it.each(["selector", "widget"])("uses the activation display after resetting an existing %s", async (mode) => {
    const h = createHarness();
    await h.controller.trigger();
    if (mode === "widget") {
      await h.controller.regionSelected({ x: 50, y: 60, width: 200, height: 150 });
    }

    let scaleFactor = 1;
    h.windowAdapter.getScaleFactor = () => scaleFactor;
    h.windowAdapter.getWorkArea = () => ({ x: 0, y: 0, width: scaleFactor * 960, height: 1080 });
    h.windowAdapter.close = () => {
      scaleFactor = 1;
      h.windowAdapter.closeMock();
    };
    h.windowAdapter.hideForCapture = async () => { scaleFactor = 1; };

    await h.controller.trigger(() => { scaleFactor = 2; });

    expect(h.captureProvider.captureActiveMonitor).toHaveBeenLastCalledWith(
      expect.objectContaining({ scaleFactor: 2 }),
    );
    expect(h.openedPayloads.at(-1)?.workArea.width).toBe(1920);
  });

  it("re-triggering while widget is open preserves active session and attaches the new screenshot to the next follow-up", async () => {
    const h = createHarness();

    await h.controller.trigger();
    const rect: LogicalRect = { x: 100, y: 120, width: 320, height: 240 };
    await h.controller.regionSelected(rect);

    expect(h.bridge.startTriageSession).toHaveBeenCalledTimes(1);
    expect(h.controller.getActiveSessionId()).toBe("sess-triage-1");

    // Re-trigger while floating widget + active session are open
    await h.controller.trigger();

    expect(h.bridge.interrupt).not.toHaveBeenCalled();
    expect(h.getUnsubscribeCount()).toBe(0);
    expect(h.windowAdapter.closeMock).not.toHaveBeenCalled();
    expect(h.windowAdapter.hideForCapture).toHaveBeenCalledTimes(1);
    expect(h.captureProvider.captureActiveMonitor).toHaveBeenCalledTimes(2);
    expect(h.openedPayloads).toHaveLength(2);
    expect(h.openedPayloads[1]?.mode).toBe("select");
    expect(h.openedPayloads[1]?.preserveSession).toBe(true);
    expect(h.controller.getActiveSessionId()).toBe("sess-triage-1");

    // Selecting a new region does NOT start a new triage session; it attaches the PNG
    await h.controller.regionSelected({ x: 50, y: 60, width: 200, height: 150 });
    expect(h.bridge.startTriageSession).toHaveBeenCalledTimes(1);
    expect(h.controller.getActiveSessionId()).toBe("sess-triage-1");

    // Next follow-up sends the attached PNG inside the SAME session
    await h.controller.sendMessage("Now look at this error too");
    expect(h.bridge.sendFollowUp).toHaveBeenCalledWith(
      "sess-triage-1",
      "Now look at this error too",
      Buffer.from("fake-cropped-png").toString("base64"),
    );

    // Subsequent follow-up does not re-send the already consumed screenshot
    await h.controller.sendMessage("Thanks");
    expect(h.bridge.sendFollowUp).toHaveBeenLastCalledWith(
      "sess-triage-1",
      "Thanks",
    );
  });

  it("dismissing during an add-screenshot capture returns to the existing widget without closing the session", async () => {
    const h = createHarness();

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });
    expect(h.controller.getActiveSessionId()).toBe("sess-triage-1");

    await h.controller.trigger();
    expect(h.openedPayloads.at(-1)?.mode).toBe("select");

    // Esc cancels the extra screenshot capture and restores widget mode
    h.controller.dismiss();
    expect(h.bridge.interrupt).not.toHaveBeenCalled();
    expect(h.windowAdapter.closeMock).not.toHaveBeenCalled();
    expect(h.controller.getActiveSessionId()).toBe("sess-triage-1");
    expect(h.windowAdapter.sendInit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: "widget",
        preserveSession: true,
        frozenFrameDataUrl: null,
      }),
    );
  });

  it("dismissing interrupts active turn, closes window, and remembers lastSessionId", async () => {
    const h = createHarness();

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });

    expect(h.controller.getActiveSessionId()).toBe("sess-triage-1");

    h.controller.dismiss();

    expect(h.bridge.interrupt).toHaveBeenCalledWith("sess-triage-1");
    expect(h.windowAdapter.closeMock).toHaveBeenCalledTimes(1);
    expect(h.windowAdapter.isOpen()).toBe(false);
    expect(h.controller.getActiveSessionId()).toBeNull();
    expect(h.controller.getLastSessionId()).toBe("sess-triage-1");
    expect(h.stateChanges.at(-1)).toEqual({ lastSessionId: "sess-triage-1" });
  });

  it("parses triage JSON into triage_result without leaking raw JSON into text_delta", async () => {
    const h = createHarness();

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 20, y: 30, width: 240, height: 180 });

    h.emitSessionEvent({
      type: "activity",
      activity: { phase: "streaming" },
    });
    h.emitSessionEvent({
      type: "text_delta",
      delta: '{"summary":"TypeScript error in main.ts","suggestion":"Explain the TS error"}',
      messageId: "msg-1",
      ordinal: 0,
    });
    h.emitSessionEvent({
      type: "text_ended",
      text: '{"summary":"TypeScript error in main.ts","suggestion":"Explain the TS error"}',
      messageId: "msg-1",
      ordinal: 0,
    });

    expect(h.sentUpdates.some((u) => u.type === "text_delta")).toBe(false);
    expect(h.sentUpdates.some((u) => u.type === "text_ended")).toBe(false);
    expect(h.sentUpdates).toContainEqual({
      type: "triage_result",
      triage: {
        summary: "TypeScript error in main.ts",
        suggestion: "Explain the TS error",
      },
    });

    // Subsequent follow-up streams normal text_delta / text_ended to UI
    await h.controller.sendMessage("Fix it");
    expect(h.bridge.sendFollowUp).toHaveBeenCalledWith("sess-triage-1", "Fix it");

    h.emitSessionEvent({
      type: "text_delta",
      delta: "Here is the fix",
      messageId: "msg-2",
      ordinal: 0,
    });
    expect(h.sentUpdates).toContainEqual({
      type: "text_delta",
      delta: "Here is the fix",
      messageId: "msg-2",
      ordinal: 0,
    });
  });

  it("defers triage for autoListenAfterSelection + configured STT and falls back to triage on cancel", async () => {
    const h = createHarness({
      voice: {
        enabled: true,
        autoListenAfterSelection: true,
        baseUrl: "https://api.openai.com/v1",
        model: "whisper-1",
      },
    });

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 40, y: 50, width: 300, height: 220 });

    expect(h.bridge.startTriageSession).not.toHaveBeenCalled();
    expect(h.sentUpdates).toContainEqual({ type: "auto_listen", active: true });
    expect(h.sentUpdates).toContainEqual({
      type: "activity",
      activity: { phase: "idle" },
    });

    // Cancel / silent voice falls back to triage
    await h.controller.cancelAutoListen();

    expect(h.sentUpdates).toContainEqual({ type: "auto_listen", active: false });
    expect(h.bridge.startTriageSession).toHaveBeenCalledTimes(1);
    expect(h.controller.getActiveSessionId()).toBe("sess-triage-1");
  });

  it("submits spoken voice message directly with cropped PNG when auto-listen succeeds", async () => {
    const h = createHarness({
      voice: {
        enabled: true,
        autoListenAfterSelection: true,
        baseUrl: "https://api.openai.com/v1",
        model: "whisper-1",
      },
    });

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 40, y: 50, width: 300, height: 220 });

    expect(h.bridge.startTriageSession).not.toHaveBeenCalled();

    await h.controller.sendMessage("What is this error?");

    expect(h.bridge.startTriageSession).not.toHaveBeenCalled();
    expect(h.bridge.startDirectSession).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "What is this error?",
        pngBase64: Buffer.from("fake-cropped-png").toString("base64"),
      }),
    );
    expect(h.controller.getActiveSessionId()).toBe("sess-direct-1");
  });

  it("handoff invokes launchHandoff with active sessionId and immediately dismisses widget", async () => {
    const h = createHarness();

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });

    await h.controller.handoffToOpenCode();

    expect(h.handoff.detect).toHaveBeenCalledTimes(1);
    expect(h.handoff.resolvePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-triage-1",
      }),
    );
    expect(h.handoff.launch).toHaveBeenCalledTimes(1);
    expect(h.windowAdapter.closeMock).toHaveBeenCalledTimes(1);
    expect(h.windowAdapter.isOpen()).toBe(false);
    expect(h.bridge.interrupt).not.toHaveBeenCalled();
    expect(h.controller.getLastSessionId()).toBe("sess-triage-1");
  });

  it("reopenLastSession loads messages and opens overlay in widget mode", async () => {
    const h = createHarness();

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });
    h.controller.dismiss();

    await h.controller.reopenLastSession();

    expect(h.bridge.getSessionMessages).toHaveBeenCalledWith("sess-triage-1");
    expect(h.openedPayloads.at(-1)).toMatchObject({
      mode: "widget",
      messages: [
        { id: "m1", role: "user", text: "Hello", createdAt: 100 },
        { id: "m2", role: "assistant", text: "Hi there!", createdAt: 200 },
      ],
    });
    expect(h.controller.getActiveSessionId()).toBe("sess-triage-1");
  });

  it("keeps preload.cts channels and TuxSelectBridge methods aligned with ipc-contracts and packages/ui/src/bridge.ts", () => {
    const preloadSrc = readFileSync(
      path.resolve(import.meta.dirname, "../preload.cts"),
      "utf8",
    );
    const uiBridgeSrc = readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../../packages/ui/src/bridge.ts",
      ),
      "utf8",
    );

    for (const channel of Object.values(IPC_CHANNELS)) {
      expect(preloadSrc).toContain(`"${channel}"`);
    }

    const methodMatches = Array.from(
      uiBridgeSrc.matchAll(/^\s{2}([a-zA-Z0-9_]+)\(/gm),
    ).map((m) => m[1]!);
    expect(methodMatches.length).toBeGreaterThan(20);

    const bridgeKeyCheck: Record<keyof TuxSelectBridge, true> = {
      getInitialPayload: true,
      onOverlayInit: true,
      regionSelected: true,
      typeToSkip: true,
      updateShape: true,
      beginDrag: true,
      endDrag: true,
      dismiss: true,
      openSettings: true,
      onSessionUpdate: true,
      sendMessage: true,
      replyPermission: true,
      handoffToOpenCode: true,
      copyText: true,
      transcribeAudio: true,
      cancelAutoListen: true,
      getConfig: true,
      updateConfig: true,
      hasSttApiKey: true,
      setSttApiKey: true,
      getOpenCodeStatus: true,
      listModels: true,
      listAgents: true,
      getDetectedInstall: true,
      getLinuxEnv: true,
      testSttConnection: true,
      completeOnboarding: true,
      requestWaylandCapturePermission: true,
    };

    for (const method of methodMatches) {
      expect(bridgeKeyCheck).toHaveProperty(method);
      expect(preloadSrc).toContain(`${method}:`);
    }
  });

  it("interrupts late-resolving startTriageSession and unsubscribes when dismissed mid-flight", async () => {
    const h = createHarness();
    let resolveTriage!: (val: { sessionId: string; unsubscribe?: () => void }) => void;
    const lateUnsubscribe = vi.fn();
    h.bridge.startTriageSession.mockImplementationOnce(
      () =>
        new Promise<{ sessionId: string; unsubscribe?: () => void }>((resolve) => {
          resolveTriage = resolve;
        }),
    );

    await h.controller.trigger();
    const regionPromise = h.controller.regionSelected({
      x: 10,
      y: 20,
      width: 200,
      height: 150,
    });

    // Wait for startTriageSession to be invoked while still pending
    await vi.waitFor(() => {
      expect(h.bridge.startTriageSession).toHaveBeenCalledTimes(1);
    });

    h.controller.dismiss();
    resolveTriage({ sessionId: "sess-late-triage", unsubscribe: lateUnsubscribe });
    await regionPromise;

    expect(lateUnsubscribe).toHaveBeenCalledTimes(1);
    expect(h.bridge.interrupt).toHaveBeenCalledWith("sess-late-triage");
    expect(h.bridge.subscribeSession).not.toHaveBeenCalled();
    expect(h.controller.getActiveSessionId()).toBeNull();
  });

  it("does not open the overlay window when dismissed while captureScreen is pending", async () => {
    const h = createHarness();
    let resolveCapture!: (frame: CaptureFrame) => void;
    h.captureProvider.captureActiveMonitor.mockImplementationOnce(
      () =>
        new Promise<CaptureFrame>((resolve) => {
          resolveCapture = resolve;
        }),
    );

    const triggerPromise = h.controller.trigger();
    await vi.waitFor(() => {
      expect(h.captureProvider.captureActiveMonitor).toHaveBeenCalledTimes(1);
    });

    h.controller.dismiss();
    resolveCapture(createFakeFrame());
    await triggerPromise;

    expect(h.windowAdapter.openMock).not.toHaveBeenCalled();
    expect(h.windowAdapter.isOpen()).toBe(false);
    expect(h.controller.getInitialPayload()).toBeNull();
  });

  it("handoffToOpenCode emits an error and does not launch when activeSessionId is null even if lastSessionId exists", async () => {
    const h = createHarness();

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });
    h.controller.dismiss();

    expect(h.controller.getLastSessionId()).toBe("sess-triage-1");
    expect(h.controller.getActiveSessionId()).toBeNull();

    // Open a fresh sessionless widget (type-to-skip)
    await h.controller.trigger();
    await h.controller.typeToSkip("draft question");
    h.sentUpdates.length = 0;

    await h.controller.handoffToOpenCode();

    expect(h.handoff.detect).not.toHaveBeenCalled();
    expect(h.handoff.launch).not.toHaveBeenCalled();
    expect(h.sentUpdates).toContainEqual({
      type: "error",
      message: "No active OpenCode session to hand off yet.",
    });
  });

  it("clears inTriageTurn on activity error even when triage buffer is empty", async () => {
    const h = createHarness();

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });

    // Error arrives before any triage text tokens
    h.emitSessionEvent({
      type: "activity",
      activity: { phase: "error", detail: "Model failed" },
    });

    // Follow-up should stream text_delta normally because inTriageTurn was cleared
    await h.controller.sendMessage("Retry question");
    h.emitSessionEvent({
      type: "text_delta",
      delta: "Answer",
      messageId: "m-next",
      ordinal: 0,
    });
    expect(h.sentUpdates).toContainEqual({
      type: "text_delta",
      delta: "Answer",
      messageId: "m-next",
      ordinal: 0,
    });
  });

  it("pairs hideForCapture with showAfterCapture when freezeOnTrigger is false (success, failure, and dismissed mid-capture)", async () => {
    // 1. Capture success
    const hSuccess = createHarness({ capture: { freezeOnTrigger: false } });
    await hSuccess.controller.trigger();
    expect(hSuccess.captureProvider.captureActiveMonitor).not.toHaveBeenCalled();

    await hSuccess.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });
    expect(hSuccess.windowAdapter.hideForCapture).toHaveBeenCalledTimes(1);
    expect(hSuccess.windowAdapter.showAfterCapture).toHaveBeenCalledTimes(1);

    // 2. Capture failure still restores window
    const hFailure = createHarness({ capture: { freezeOnTrigger: false } });
    hFailure.captureProvider.captureActiveMonitor.mockRejectedValueOnce(
      new Error("Portal denied"),
    );
    await hFailure.controller.trigger();
    await hFailure.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });
    expect(hFailure.windowAdapter.hideForCapture).toHaveBeenCalledTimes(1);
    expect(hFailure.windowAdapter.showAfterCapture).toHaveBeenCalledTimes(1);
    expect(hFailure.sentUpdates).toContainEqual({
      type: "error",
      message: "Portal denied",
    });

    // 3. Dismissed mid-capture does NOT call showAfterCapture
    const hDismissed = createHarness({ capture: { freezeOnTrigger: false } });
    let resolveCapture!: (frame: CaptureFrame) => void;
    hDismissed.captureProvider.captureActiveMonitor.mockImplementationOnce(
      () =>
        new Promise<CaptureFrame>((resolve) => {
          resolveCapture = resolve;
        }),
    );
    await hDismissed.controller.trigger();
    const regionPromise = hDismissed.controller.regionSelected({
      x: 10,
      y: 20,
      width: 200,
      height: 150,
    });
    await vi.waitFor(() => {
      expect(hDismissed.captureProvider.captureActiveMonitor).toHaveBeenCalledTimes(1);
    });
    hDismissed.controller.dismiss();
    resolveCapture(createFakeFrame());
    await regionPromise;
    expect(hDismissed.windowAdapter.hideForCapture).toHaveBeenCalledTimes(1);
    expect(hDismissed.windowAdapter.showAfterCapture).not.toHaveBeenCalled();
  });

  it("receives early events via pre-prompt hook before startTriageSession resolves", async () => {
    const h = createHarness();
    h.bridge.startTriageSession.mockImplementationOnce(
      async (input: { onUpdate?: (u: MappedSessionUpdate) => void }) => {
        input.onUpdate?.({
          type: "activity",
          activity: { phase: "error", detail: "Immediate failure" },
        });
        return { sessionId: "sess-early-fail", unsubscribe: vi.fn() };
      },
    );

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });

    expect(h.sentUpdates).toContainEqual({
      type: "activity",
      activity: { phase: "error", detail: "Immediate failure" },
    });
    expect(h.bridge.unlockTriageSession).toHaveBeenCalledWith("sess-early-fail");
  });

  it("unlocks triage permissions on idle and before handoffToOpenCode and openLastInOpenCode even without follow-up", async () => {
    const h = createHarness();
    const order: string[] = [];
    h.bridge.unlockTriageSession.mockImplementation(async (id: string) => {
      order.push(`unlock:${id}`);
    });
    h.handoff.launch.mockImplementation(() => {
      order.push("launch");
    });

    await h.controller.trigger();
    await h.controller.regionSelected({ x: 10, y: 20, width: 200, height: 150 });

    // Triage idle unlocks permissions automatically
    h.emitSessionEvent({ type: "activity", activity: { phase: "idle" } });
    expect(h.bridge.unlockTriageSession).toHaveBeenCalledWith("sess-triage-1");

    // Handoff without any follow-up still calls unlockTriageSession right before launch
    order.length = 0;
    await h.controller.handoffToOpenCode();
    expect(order).toEqual(["unlock:sess-triage-1", "launch"]);

    // openLastInOpenCode from tray also unlocks before launch
    order.length = 0;
    await h.controller.openLastInOpenCode();
    expect(order).toEqual(["unlock:sess-triage-1", "launch"]);
  });

  it("aligns pre-captured multi-monitor frame to the actual display after window.open()", async () => {
    const h = createHarness();
    const order: string[] = [];
    const rightMonitorPng = Buffer.from("right-monitor-cropped-png");
    const rawCombinedFrame = createFakeFrame();

    h.captureProvider.captureActiveMonitor.mockResolvedValueOnce(rawCombinedFrame);
    h.windowAdapter.openMock.mockImplementationOnce(() => {
      order.push("open");
    });
    const alignCapturedFrame = vi.fn(async (frame: CaptureFrame) => {
      order.push("align");
      expect(frame).toBe(rawCombinedFrame);
      return {
        frame: {
          pngBuffer: rightMonitorPng,
          width: 1920,
          height: 1080,
          scaleFactor: 1,
        },
        workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      };
    });
    h.windowAdapter.alignCapturedFrame = alignCapturedFrame;

    await h.controller.trigger();

    expect(order).toEqual(["open", "align"]);
    expect(h.windowAdapter.openMock).toHaveBeenCalledWith(
      expect.objectContaining({ frozenFrameDataUrl: null }),
    );
    expect(h.windowAdapter.sendInit).toHaveBeenCalledWith(
      expect.objectContaining({
        frozenFrameDataUrl: `data:image/png;base64,${rightMonitorPng.toString("base64")}`,
      }),
    );
    expect(h.controller.getInitialPayload()?.frozenFrameDataUrl).toBe(
      `data:image/png;base64,${rightMonitorPng.toString("base64")}`,
    );
  });
});
