import { useEffect, useRef } from "react";
import type { TranslationKey } from "@tux-select/core/i18n";
import {
  useVoiceRecorder,
  type VoiceRecorderStatus,
} from "../hooks/useVoiceRecorder.js";
import { acceptGhostSuggestion } from "../utils/ui-logic.js";

export interface PromptBarProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit: (text: string) => void;
  onHandoff: () => void;
  ghostSuggestion: string | null;
  voiceEnabled: boolean;
  sttConfigured: boolean;
  autoListenActive?: boolean;
  cancelVoiceSignal?: number;
  transcribeAudio: (
    audioBytes: Uint8Array,
    mimeType: string,
  ) => Promise<{ text: string }>;
  onCancelAutoListen?: () => void;
  onVoiceStatusChange?: (status: VoiceRecorderStatus) => void;
  onVoiceError?: (message: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  t: (key: TranslationKey, vars?: Record<string, string>) => string;
}

export function PromptBar({
  value,
  onChange,
  onSubmit,
  onHandoff,
  ghostSuggestion,
  voiceEnabled,
  sttConfigured,
  autoListenActive = false,
  cancelVoiceSignal = 0,
  transcribeAudio,
  onCancelAutoListen,
  onVoiceStatusChange,
  onVoiceError,
  disabled = false,
  autoFocus = true,
  t,
}: PromptBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const autoListenTriggeredRef = useRef(false);
  const lastCancelSignalRef = useRef(cancelVoiceSignal);

  const {
    status: recorderStatus,
    level: recorderLevel,
    start: startRecording,
    stop: stopRecording,
    cancel: cancelRecording,
  } = useVoiceRecorder({
    transcribeAudio,
    onTranscript: (transcript) => {
      if (autoListenTriggeredRef.current) {
        autoListenTriggeredRef.current = false;
        onSubmit(transcript);
        return;
      }
      const next = value.trim() ? `${value.trimEnd()} ${transcript}` : transcript;
      onChange(next);
      inputRef.current?.focus();
    },
    onEmptyTranscript: () => {
      if (autoListenTriggeredRef.current || autoListenActive) {
        autoListenTriggeredRef.current = false;
        onCancelAutoListen?.();
      }
    },
    onCancel: () => {
      autoListenTriggeredRef.current = false;
      onCancelAutoListen?.();
    },
    onError: (msg) => {
      const wasAutoListen = autoListenTriggeredRef.current || autoListenActive;
      autoListenTriggeredRef.current = false;
      if (wasAutoListen) {
        onCancelAutoListen?.();
      }
      onVoiceError?.(msg);
    },
  });

  useEffect(() => {
    onVoiceStatusChange?.(recorderStatus);
  }, [onVoiceStatusChange, recorderStatus]);

  useEffect(() => {
    if (autoFocus) {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }
  }, [autoFocus]);

  useEffect(() => {
    if (!autoListenActive) {
      if (recorderStatus === "idle") {
        autoListenTriggeredRef.current = false;
      }
      return;
    }

    if (
      voiceEnabled &&
      sttConfigured &&
      recorderStatus === "idle" &&
      !autoListenTriggeredRef.current
    ) {
      autoListenTriggeredRef.current = true;
      void startRecording();
    }
  }, [
    autoListenActive,
    recorderStatus,
    startRecording,
    sttConfigured,
    voiceEnabled,
  ]);

  useEffect(() => {
    if (cancelVoiceSignal !== lastCancelSignalRef.current) {
      lastCancelSignalRef.current = cancelVoiceSignal;
      if (recorderStatus === "listening") {
        cancelRecording();
      }
    }
  }, [cancelRecording, cancelVoiceSignal, recorderStatus]);

  useEffect(() => {
    if (recorderStatus !== "listening") {
      return;
    }
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (
        !event.defaultPrevented &&
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.isComposing
      ) {
        event.preventDefault();
        stopRecording();
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown);
    };
  }, [recorderStatus, stopRecording]);

  const showGhost =
    value.length === 0 &&
    typeof ghostSuggestion === "string" &&
    ghostSuggestion.trim().length > 0 &&
    recorderStatus === "idle";

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Tab") {
      const accepted = acceptGhostSuggestion(value, ghostSuggestion);
      if (accepted.accepted) {
        event.preventDefault();
        onChange(accepted.nextValue);
      }
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (recorderStatus === "listening") {
        stopRecording();
        return;
      }
      const trimmed = value.trim();
      if (trimmed.length > 0 && !disabled) {
        onSubmit(trimmed);
      }
    }
  };

  const handleMicClick = () => {
    if (!sttConfigured) {
      onVoiceError?.(t("error.sttUnconfigured"));
      return;
    }
    if (recorderStatus === "listening") {
      stopRecording();
    } else if (recorderStatus === "idle") {
      autoListenTriggeredRef.current = false;
      void startRecording();
    }
  };

  const handleSubmitClick = () => {
    const trimmed = value.trim();
    if (trimmed.length > 0 && !disabled) {
      onSubmit(trimmed);
    }
  };

  const micTitle =
    recorderStatus === "listening"
      ? t("prompt.micListening")
      : recorderStatus === "transcribing"
        ? t("prompt.micTranscribing")
        : t("prompt.micTooltip");

  const micClass = [
    "ts-prompt-btn",
    "ts-mic-btn",
    recorderStatus === "listening" ? "is-listening" : "",
    recorderStatus === "transcribing" ? "is-transcribing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="ts-prompt-bar">
      <div className="ts-prompt-input-wrap">
        {showGhost ? (
          <div className="ts-prompt-ghost" aria-hidden="true">
            <span className="ts-prompt-ghost-text">{ghostSuggestion}</span>
            <span className="ts-tab-badge">{t("prompt.tabBadge")}</span>
          </div>
        ) : null}

        <input
          ref={inputRef}
          type="text"
          className="ts-prompt-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={showGhost ? "" : t("prompt.placeholder")}
          disabled={disabled}
          aria-label={t("prompt.placeholder")}
        />
      </div>

      <div className="ts-prompt-actions">
        {voiceEnabled ? (
          <button
            type="button"
            className={micClass}
            onClick={handleMicClick}
            disabled={disabled || recorderStatus === "transcribing"}
            title={micTitle}
            aria-label={micTitle}
            style={
              recorderStatus === "listening"
                ? { transform: `scale(${1 + recorderLevel * 0.14})` }
                : undefined
            }
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" x2="12" y1="19" y2="22" />
            </svg>
          </button>
        ) : null}

        <button
          type="button"
          className="ts-prompt-btn ts-handoff-btn"
          onClick={onHandoff}
          title={t("prompt.handoffTooltip")}
          aria-label={t("prompt.handoffTooltip")}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="4 17 10 11 4 5" />
            <line x1="12" x2="20" y1="19" y2="19" />
          </svg>
        </button>

        <button
          type="button"
          className="ts-prompt-btn ts-send-btn"
          onClick={handleSubmitClick}
          disabled={disabled || value.trim().length === 0}
          title={t("prompt.send")}
          aria-label={t("prompt.send")}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12h14" />
            <path d="m12 5 7 7-7 7" />
          </svg>
        </button>
      </div>
    </div>
  );
}
