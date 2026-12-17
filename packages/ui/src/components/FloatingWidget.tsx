import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type {
  AgentActivity,
  PendingPermission,
  TriageResult,
  WidgetMessage,
} from "@tux-select/core";
import type { TranslationKey } from "@tux-select/core/i18n";
import type { LogicalRect } from "@tux-select/platform-linux";
import {
  computeAnchoredWidgetPosition,
  type LogicalPoint,
} from "@tux-select/platform-linux/geometry";
import type { OverlayVoiceState } from "../bridge.js";
import type { VoiceRecorderStatus } from "../hooks/useVoiceRecorder.js";
import { ActivityPill } from "./ActivityPill.js";
import { MessageBubble } from "./MessageBubble.js";
import { PermissionPill } from "./PermissionPill.js";
import { PromptBar } from "./PromptBar.js";
import { computeWidgetShapeRect } from "../utils/ui-logic.js";

export interface FloatingWidgetProps {
  windowMode?: "shaped" | "compact";
  workArea: LogicalRect;
  anchor: LogicalRect | LogicalPoint;
  selectionRect?: LogicalRect;
  cropDataUrl?: string | null;
  triage?: TriageResult | null;
  messages: WidgetMessage[];
  activity: AgentActivity;
  pendingPermission: PendingPermission | null;
  voice: OverlayVoiceState;
  autoListenActive: boolean;
  draft: string;
  errorText?: string | null;
  t: (key: TranslationKey, vars?: Record<string, string>) => string;
  onDraftChange: (next: string) => void;
  onSendMessage: (text: string) => void;
  onReplyPermission: (
    permissionId: string,
    decision: "allow" | "deny",
  ) => Promise<void> | void;
  onHandoff: () => void;
  onCopy: (text: string) => void;
  onTranscribeAudio: (
    audioBytes: Uint8Array,
    mimeType: string,
  ) => Promise<{ text: string }>;
  onCancelAutoListen: () => void;
  onOpenSettings: () => void;
  onDismiss: () => void;
  onUpdateShape: (rect: LogicalRect) => void;
  onBeginDrag: () => void;
  onEndDrag: (rect: LogicalRect) => void;
}

const DEFAULT_WIDGET_WIDTH = 420;
const DEFAULT_WIDGET_HEIGHT = 180;
const WIDGET_MARGIN = 12;

function clampPointToWorkArea(
  point: LogicalPoint,
  size: { width: number; height: number },
  workArea: LogicalRect,
): LogicalPoint {
  const minX = workArea.x + WIDGET_MARGIN;
  const maxX = Math.max(
    minX,
    workArea.x + workArea.width - WIDGET_MARGIN - size.width,
  );
  const minY = workArea.y + WIDGET_MARGIN;
  const maxY = Math.max(
    minY,
    workArea.y + workArea.height - WIDGET_MARGIN - size.height,
  );
  return {
    x: Math.min(Math.max(point.x, minX), maxX),
    y: Math.min(Math.max(point.y, minY), maxY),
  };
}

export function FloatingWidget({
  windowMode = "shaped",
  workArea,
  anchor,
  selectionRect,
  cropDataUrl,
  triage,
  messages,
  activity,
  pendingPermission,
  voice,
  autoListenActive,
  draft,
  errorText,
  t,
  onDraftChange,
  onSendMessage,
  onReplyPermission,
  onHandoff,
  onCopy,
  onTranscribeAudio,
  onCancelAutoListen,
  onOpenSettings,
  onDismiss,
  onUpdateShape,
  onBeginDrag,
  onEndDrag,
}: FloatingWidgetProps) {
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);
  const hasDraggedRef = useRef(false);
  const isDraggingRef = useRef(false);

  const [position, setPosition] = useState<LogicalPoint>(() =>
    computeAnchoredWidgetPosition({
      anchor,
      widgetSize: { width: DEFAULT_WIDGET_WIDTH, height: DEFAULT_WIDGET_HEIGHT },
      workArea,
      margin: WIDGET_MARGIN,
    }),
  );
  const positionRef = useRef(position);
  positionRef.current = position;

  const [voiceStatus, setVoiceStatus] = useState<VoiceRecorderStatus>("idle");
  const [cancelVoiceSignal, setCancelVoiceSignal] = useState(0);
  const [localVoiceError, setLocalVoiceError] = useState<string | null>(null);

  const isCompactWindow = windowMode === "compact";

  const emitShape = useCallback(
    (overridePos?: LogicalPoint) => {
      const el = widgetRef.current;
      if (!el) {
        return;
      }
      if (isCompactWindow) {
        onUpdateShape({
          x: 0,
          y: 0,
          width: Math.ceil(el.offsetWidth || DEFAULT_WIDGET_WIDTH),
          height: Math.ceil(el.offsetHeight || DEFAULT_WIDGET_HEIGHT),
        });
        return;
      }
      const pos = overridePos ?? positionRef.current;
      onUpdateShape(
        computeWidgetShapeRect({
          x: pos.x,
          y: pos.y,
          offsetWidth: el.offsetWidth,
          offsetHeight: el.offsetHeight,
          fallbackWidth: DEFAULT_WIDGET_WIDTH,
          fallbackHeight: DEFAULT_WIDGET_HEIGHT,
        }),
      );
    },
    [isCompactWindow, onUpdateShape],
  );

  // Re-anchor cleanly before user drags if anchor/workArea changes.
  useEffect(() => {
    if (isCompactWindow || hasDraggedRef.current) {
      return;
    }
    const el = widgetRef.current;
    const width = el?.offsetWidth || DEFAULT_WIDGET_WIDTH;
    const height = el?.offsetHeight || DEFAULT_WIDGET_HEIGHT;
    const nextPos = computeAnchoredWidgetPosition({
      anchor,
      widgetSize: { width, height },
      workArea,
      margin: WIDGET_MARGIN,
    });
    setPosition(nextPos);
  }, [anchor, workArea]);

  // Keep Wayland surface shape synced with exact untransformed widget bounds.
  useLayoutEffect(() => {
    if (!isDraggingRef.current) {
      emitShape();
    }
  }, [emitShape, position.x, position.y]);

  useLayoutEffect(() => {
    const el = widgetRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(() => {
      if (isDraggingRef.current) {
        return;
      }
      if (isCompactWindow) {
        emitShape();
        return;
      }
      const clamped = clampPointToWorkArea(
        positionRef.current,
        {
          width: el.offsetWidth || DEFAULT_WIDGET_WIDTH,
          height: el.offsetHeight || DEFAULT_WIDGET_HEIGHT,
        },
        workArea,
      );
      if (
        clamped.x !== positionRef.current.x ||
        clamped.y !== positionRef.current.y
      ) {
        setPosition(clamped);
        emitShape(clamped);
      } else {
        emitShape();
      }
    });

    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [emitShape, isCompactWindow, workArea]);

  // Auto-scroll message stream when bubbles grow or stream.
  useEffect(() => {
    const streamEl = streamRef.current;
    if (streamEl) {
      streamEl.scrollTop = streamEl.scrollHeight;
    }
  }, [messages, triage, pendingPermission, activity.phase, errorText]);

  // Escape closes widget (or cancels active voice listening first).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (voiceStatus === "listening") {
        setCancelVoiceSignal((n) => n + 1);
        return;
      }
      onDismiss();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onDismiss, voiceStatus]);

  const handleGripMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (isCompactWindow || event.button !== 0) {
      return;
    }
    event.preventDefault();

    const startMouseX = event.clientX;
    const startMouseY = event.clientY;
    const startPos = { ...positionRef.current };

    hasDraggedRef.current = true;
    isDraggingRef.current = true;
    onBeginDrag();

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const el = widgetRef.current;
      const width = el?.offsetWidth || DEFAULT_WIDGET_WIDTH;
      const height = el?.offsetHeight || DEFAULT_WIDGET_HEIGHT;
      const next = clampPointToWorkArea(
        {
          x: startPos.x + (moveEvent.clientX - startMouseX),
          y: startPos.y + (moveEvent.clientY - startMouseY),
        },
        { width, height },
        workArea,
      );
      positionRef.current = next;
      setPosition(next);
    };

    const handleMouseUp = () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      isDraggingRef.current = false;

      const el = widgetRef.current;
      const width = el?.offsetWidth || DEFAULT_WIDGET_WIDTH;
      const height = el?.offsetHeight || DEFAULT_WIDGET_HEIGHT;
      const finalPos = positionRef.current;
      onEndDrag({
        x: Math.round(finalPos.x),
        y: Math.round(finalPos.y),
        width: Math.round(width),
        height: Math.round(height),
      });
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  const triageMessage: WidgetMessage | null =
    triage && triage.summary
      ? {
          id: "__triage__",
          role: "assistant",
          text: triage.summary,
          createdAt: 0,
        }
      : null;

  const displayError = localVoiceError ?? errorText ?? null;
  const hasStreamContent =
    Boolean(triageMessage) ||
    messages.length > 0 ||
    pendingPermission !== null ||
    activity.phase !== "idle" ||
    Boolean(displayError);

  const compactStyle: CSSProperties = {
    "--work-area-height": `${Math.max(480, Math.round(workArea.height))}px`,
  } as CSSProperties;

  return (
    <div
      ref={widgetRef}
      className={`ts-widget-stack${isCompactWindow ? " is-compact" : ""}`}
      style={
        isCompactWindow ? compactStyle : { left: position.x, top: position.y }
      }
    >
      <div className="ts-widget-grip-row">
        <div
          className="ts-widget-grip"
          onMouseDown={handleGripMouseDown}
          aria-hidden="true"
        >
          <span className="ts-widget-grip-pill" />
        </div>

        <div className="ts-widget-micro-actions">
          <button
            type="button"
            className="ts-icon-btn"
            onClick={onOpenSettings}
            title={t("settings.title")}
            aria-label={t("settings.title")}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
          </button>
          <button
            type="button"
            className="ts-icon-btn"
            onClick={onDismiss}
            title={t("widget.close")}
            aria-label={t("widget.close")}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      </div>

      {cropDataUrl ? (
        <div className="ts-crop-chip">
          <img
            className="ts-crop-thumb"
            src={cropDataUrl}
            alt=""
            draggable={false}
          />
          {selectionRect ? (
            <span className="ts-crop-meta">
              {Math.round(selectionRect.width)} × {Math.round(selectionRect.height)}
            </span>
          ) : null}
        </div>
      ) : null}

      {hasStreamContent ? (
        <div ref={streamRef} className="ts-bubble-stream">
          {triageMessage ? (
            <MessageBubble
              message={triageMessage}
              t={t}
              onCopy={onCopy}
              variant="triage"
            />
          ) : null}

          {messages.map((msg) => (
            <MessageBubble
              key={msg.id}
              message={msg}
              t={t}
              onCopy={onCopy}
            />
          ))}

          {pendingPermission ? (
            <PermissionPill
              permission={pendingPermission}
              t={t}
              onReply={onReplyPermission}
            />
          ) : null}

          {displayError ? (
            <div className="ts-bubble ts-bubble-error">{displayError}</div>
          ) : null}

          <ActivityPill activity={activity} t={t} />
        </div>
      ) : null}

      <PromptBar
        value={draft}
        onChange={(next) => {
          if (localVoiceError) {
            setLocalVoiceError(null);
          }
          onDraftChange(next);
        }}
        onSubmit={(text) => {
          setLocalVoiceError(null);
          onSendMessage(text);
        }}
        onHandoff={onHandoff}
        ghostSuggestion={triage?.suggestion ?? null}
        voiceEnabled={voice.enabled}
        sttConfigured={voice.sttConfigured}
        autoListenActive={autoListenActive}
        cancelVoiceSignal={cancelVoiceSignal}
        transcribeAudio={onTranscribeAudio}
        onCancelAutoListen={onCancelAutoListen}
        onVoiceStatusChange={setVoiceStatus}
        onVoiceError={(msg) => setLocalVoiceError(msg)}
        t={t}
      />
    </div>
  );
}
