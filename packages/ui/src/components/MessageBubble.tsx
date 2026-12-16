import { useEffect, useMemo, useRef, useState } from "react";
import type { WidgetMessage } from "@tux-select/core";
import type { TranslationKey } from "@tux-select/core/i18n";
import { renderSafeMarkdown } from "../utils/ui-logic.js";

export interface MessageBubbleProps {
  message: WidgetMessage;
  t: (key: TranslationKey, vars?: Record<string, string>) => string;
  onCopy: (text: string) => void;
  variant?: "default" | "triage";
}

export function MessageBubble({
  message,
  t,
  onCopy,
  variant = "default",
}: MessageBubbleProps) {
  const [copiedFull, setCopiedFull] = useState(false);
  const mdRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const copyLabel = t("prompt.copy");
  const copiedLabel = t("prompt.copied");

  const renderedHtml = useMemo(() => {
    if (message.role === "user") {
      return "";
    }
    return renderSafeMarkdown(message.text, { copyLabel });
  }, [copyLabel, message.role, message.text]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyFull = () => {
    if (!message.text) {
      return;
    }
    onCopy(message.text);
    setCopiedFull(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedFull(false);
    }, 1400);
  };

  const handleMarkdownClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const copyButton = target?.closest<HTMLButtonElement>("[data-copy-code]");
    if (!copyButton) {
      return;
    }

    const block = copyButton.closest(".ts-code-block");
    const codeEl = block?.querySelector("pre code");
    const codeText = codeEl?.textContent ?? "";
    if (!codeText) {
      return;
    }

    onCopy(codeText);
    copyButton.textContent = copiedLabel;
    window.setTimeout(() => {
      if (copyButton.isConnected) {
        copyButton.textContent = copyLabel;
      }
    }, 1400);
  };

  if (message.role === "user") {
    return (
      <div className="ts-bubble ts-bubble-user">
        <div>{message.text}</div>
      </div>
    );
  }

  const bubbleClass =
    variant === "triage"
      ? "ts-bubble ts-bubble-triage"
      : "ts-bubble ts-bubble-assistant";

  return (
    <div className={bubbleClass}>
      {message.text ? (
        <div className="ts-bubble-header">
          <button
            type="button"
            className="ts-bubble-copy"
            onClick={handleCopyFull}
            title={copyLabel}
          >
            {copiedFull ? copiedLabel : copyLabel}
          </button>
        </div>
      ) : null}

      {message.text ? (
        <div
          ref={mdRef}
          className="ts-md"
          onClick={handleMarkdownClick}
          dangerouslySetInnerHTML={{ __html: renderedHtml }}
        />
      ) : null}

      {message.tools && message.tools.length > 0 ? (
        <div className="ts-bubble-tools">
          {message.tools.map((tool) => (
            <span key={tool.id} className="ts-tool-chip">
              <span>{tool.name}</span>
            </span>
          ))}
        </div>
      ) : null}

      {message.error ? (
        <div className="ts-bubble-error">{message.error}</div>
      ) : null}
    </div>
  );
}
