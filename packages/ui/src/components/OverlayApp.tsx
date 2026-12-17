import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentActivity,
  PendingPermission,
  TriageResult,
  WidgetMessage,
} from "@tux-select/core";
import { createTranslator } from "@tux-select/core/i18n";
import type { LogicalRect } from "@tux-select/platform-linux";
import type { LogicalPoint } from "@tux-select/platform-linux/geometry";
import {
  getBridge,
  type OverlayInitPayload,
  type OverlayVoiceState,
  type SessionUiUpdate,
} from "../bridge.js";
import { applyStreamingMessageUpdate } from "../utils/ui-logic.js";
import { FloatingWidget } from "./FloatingWidget.js";
import { SelectionOverlay } from "./SelectionOverlay.js";

function getDefaultWorkArea(): LogicalRect {
  if (typeof window === "undefined") {
    return { x: 0, y: 0, width: 1280, height: 800 };
  }
  return {
    x: 0,
    y: 0,
    width: window.innerWidth || 1280,
    height: window.innerHeight || 800,
  };
}

function resolveTheme(mode: "system" | "dark" | "light", explicit?: "dark" | "light"): "dark" | "light" {
  if (explicit) {
    return explicit;
  }
  if (mode === "light" || mode === "dark") {
    return mode;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
  ) {
    return "light";
  }
  return "dark";
}

function applyThemeTokens(resolved: "dark" | "light", glassOpacity: number): void {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  root.dataset.theme = resolved;
  const clamped = Math.min(1, Math.max(0.1, glassOpacity));
  root.style.setProperty("--glass-opacity", String(clamped));
}

export function OverlayApp() {
  const bridge = getBridge();

  const [mode, setMode] = useState<"select" | "widget">("select");
  const [windowMode, setWindowMode] = useState<"shaped" | "compact">("shaped");
  const [workArea, setWorkArea] = useState<LogicalRect>(getDefaultWorkArea);
  const [language, setLanguage] = useState("en");
  const [frozenFrameDataUrl, setFrozenFrameDataUrl] = useState<string | null>(
    null,
  );
  const [selectionRect, setSelectionRect] = useState<LogicalRect | undefined>(
    undefined,
  );
  const [anchor, setAnchor] = useState<LogicalRect | LogicalPoint>(() => {
    const area = getDefaultWorkArea();
    return { x: Math.round(area.width / 2), y: Math.round(area.height / 2) };
  });
  const [cropDataUrl, setCropDataUrl] = useState<string | null>(null);
  const [triage, setTriage] = useState<TriageResult | null>(null);
  const [messages, setMessages] = useState<WidgetMessage[]>([]);
  const [activity, setActivity] = useState<AgentActivity>({ phase: "idle" });
  const [pendingPermission, setPendingPermission] =
    useState<PendingPermission | null>(null);
  const [voice, setVoice] = useState<OverlayVoiceState>({
    enabled: false,
    autoListenAfterSelection: false,
    sttConfigured: false,
  });
  const [autoListenActive, setAutoListenActive] = useState(false);
  const [draft, setDraft] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [initGeneration, setInitGeneration] = useState(0);
  const preservingSessionRef = useRef(false);

  const t = useMemo(() => createTranslator(language), [language]);

  const applyInitPayload = useCallback((payload: OverlayInitPayload) => {
    const resolvedTheme = resolveTheme(
      payload.theme.mode,
      payload.theme.resolved,
    );
    applyThemeTokens(resolvedTheme, payload.theme.glassOpacity);

    setLanguage(payload.language || "en");
    setWindowMode(payload.windowMode ?? "shaped");
    setWorkArea(payload.workArea);
    setVoice(payload.voice);
    setMode(payload.mode);
    setFrozenFrameDataUrl(payload.frozenFrameDataUrl ?? null);

    if (payload.preserveSession) {
      preservingSessionRef.current = payload.mode === "select";
      return;
    }

    preservingSessionRef.current = false;
    setInitGeneration((g) => g + 1);
    setSelectionRect(payload.selectionRect);
    setCropDataUrl(payload.cropDataUrl ?? null);
    setTriage(payload.triage ?? null);
    setMessages(payload.messages ?? []);
    setActivity(payload.activity ?? { phase: "idle" });
    setPendingPermission(payload.pendingPermission ?? null);
    setDraft(payload.initialDraft ?? "");
    setErrorText(null);
    setAutoListenActive(false);

    if (payload.selectionRect) {
      setAnchor(payload.selectionRect);
    } else if (payload.cursor) {
      setAnchor(payload.cursor);
    } else {
      setAnchor({
        x: Math.round(payload.workArea.x + payload.workArea.width / 2),
        y: Math.round(payload.workArea.y + payload.workArea.height / 2),
      });
    }
  }, []);

  const handleSessionUpdate = useCallback((update: SessionUiUpdate) => {
    switch (update.type) {
      case "activity":
        setActivity(update.activity);
        break;

      case "text_delta":
      case "text_ended":
        setMessages((prev) => applyStreamingMessageUpdate(prev, update));
        break;

      case "permission":
        setPendingPermission(update.permission);
        setActivity({ phase: "permission" });
        break;

      case "permission_resolved":
        setPendingPermission((prev) =>
          prev && prev.id === update.permissionId ? null : prev,
        );
        break;

      case "crop_ready":
        setCropDataUrl(update.cropDataUrl);
        break;

      case "triage_result":
        setTriage(update.triage);
        break;

      case "messages_reset":
        setMessages(update.messages);
        break;

      case "user_message":
        setMessages((prev) =>
          prev.some((m) => m.id === update.message.id)
            ? prev
            : [...prev, update.message],
        );
        break;

      case "auto_listen":
        setAutoListenActive(update.active);
        break;

      case "error":
        setErrorText(update.message);
        break;
    }
  }, []);

  useEffect(() => {
    applyThemeTokens("dark", 0.88);
    if (!bridge) {
      return;
    }

    let active = true;
    void bridge.getInitialPayload().then((payload) => {
      if (active && payload) {
        applyInitPayload(payload);
      }
    });

    const unsubInit = bridge.onOverlayInit(applyInitPayload);
    const unsubSession = bridge.onSessionUpdate(handleSessionUpdate);

    return () => {
      active = false;
      unsubInit();
      unsubSession();
    };
  }, [applyInitPayload, bridge, handleSessionUpdate]);

  const handleRegionSelected = useCallback(
    (rect: LogicalRect) => {
      const keepSession = preservingSessionRef.current;
      preservingSessionRef.current = false;
      setFrozenFrameDataUrl(null);
      setSelectionRect(rect);
      if (!keepSession) {
        setAnchor(rect);
        setCropDataUrl(null);
        setTriage(null);
        setMessages([]);
        setPendingPermission(null);
        setErrorText(null);
        setActivity({ phase: "connecting" });
      }
      setMode("widget");
      void bridge?.regionSelected(rect);
    },
    [bridge],
  );

  const handleTypeToSkip = useCallback(
    (initialText: string, cursor: LogicalPoint) => {
      const keepSession = preservingSessionRef.current;
      preservingSessionRef.current = false;
      setFrozenFrameDataUrl(null);
      if (keepSession) {
        setDraft((prev) => `${prev}${initialText}`);
      } else {
        setSelectionRect(undefined);
        setAnchor(cursor);
        setCropDataUrl(null);
        setTriage(null);
        setMessages([]);
        setPendingPermission(null);
        setErrorText(null);
        setActivity({ phase: "idle" });
        setDraft(initialText);
      }
      setMode("widget");
      void bridge?.typeToSkip(initialText, cursor);
    },
    [bridge],
  );

  const handleDismiss = useCallback(() => {
    bridge?.dismiss();
  }, [bridge]);

  const handleSendMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      setAutoListenActive(false);
      setDraft("");
      setErrorText(null);
      setActivity({ phase: "thinking" });
      setMessages((prev) => [
        ...prev,
        {
          id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: "user",
          text: trimmed,
          createdAt: Date.now(),
        },
      ]);
      void bridge?.sendMessage(trimmed);
    },
    [bridge],
  );

  const handleReplyPermission = useCallback(
    async (permissionId: string, decision: "allow" | "deny") => {
      setPendingPermission(null);
      try {
        await bridge?.replyPermission(permissionId, decision);
        setActivity((prev) =>
          prev.phase === "permission" ? { phase: "thinking" } : prev,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        setActivity((prev) =>
          prev.phase === "permission" ? { phase: "error", detail: msg } : prev,
        );
        setErrorText(msg);
      }
    },
    [bridge],
  );

  const handleHandoff = useCallback(() => {
    void bridge?.handoffToOpenCode();
  }, [bridge]);

  const handleCopy = useCallback(
    (text: string) => {
      if (bridge) {
        void bridge.copyText(text);
        return;
      }
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        void navigator.clipboard.writeText(text).catch(() => {});
      }
    },
    [bridge],
  );

  const handleTranscribeAudio = useCallback(
    async (audioBytes: Uint8Array, mimeType: string) => {
      if (!bridge) {
        throw new Error(t("error.sttUnconfigured"));
      }
      return bridge.transcribeAudio(audioBytes, mimeType);
    },
    [bridge, t],
  );

  const handleCancelAutoListen = useCallback(() => {
    setAutoListenActive(false);
    void bridge?.cancelAutoListen();
  }, [bridge]);

  const handleOpenSettings = useCallback(() => {
    void bridge?.openSettings();
  }, [bridge]);

  const handleUpdateShape = useCallback(
    (rect: LogicalRect) => {
      bridge?.updateShape(rect);
    },
    [bridge],
  );

  const handleBeginDrag = useCallback(() => {
    bridge?.beginDrag();
  }, [bridge]);

  const handleEndDrag = useCallback(
    (rect: LogicalRect) => {
      bridge?.endDrag(rect);
    },
    [bridge],
  );

  if (mode === "select") {
    return (
      <SelectionOverlay
        frozenFrameDataUrl={frozenFrameDataUrl}
        t={t}
        onRegionSelected={handleRegionSelected}
        onTypeToSkip={handleTypeToSkip}
        onDismiss={handleDismiss}
      />
    );
  }

  return (
    <FloatingWidget
      key={initGeneration}
      windowMode={windowMode}
      workArea={workArea}
      anchor={anchor}
      selectionRect={selectionRect}
      cropDataUrl={cropDataUrl}
      triage={triage}
      messages={messages}
      activity={activity}
      pendingPermission={pendingPermission}
      voice={voice}
      autoListenActive={autoListenActive}
      draft={draft}
      errorText={errorText}
      t={t}
      onDraftChange={setDraft}
      onSendMessage={handleSendMessage}
      onReplyPermission={handleReplyPermission}
      onHandoff={handleHandoff}
      onCopy={handleCopy}
      onTranscribeAudio={handleTranscribeAudio}
      onCancelAutoListen={handleCancelAutoListen}
      onOpenSettings={handleOpenSettings}
      onDismiss={handleDismiss}
      onUpdateShape={handleUpdateShape}
      onBeginDrag={handleBeginDrag}
      onEndDrag={handleEndDrag}
    />
  );
}
