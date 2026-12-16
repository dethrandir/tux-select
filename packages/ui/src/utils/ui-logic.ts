import DOMPurify from "dompurify";
import { Marked, type Tokens } from "marked";
import type { WidgetMessage } from "@tux-select/core";

export type StreamingTextUpdate =
  | { type: "text_delta"; delta: string; messageId: string; ordinal: number }
  | { type: "text_ended"; text: string; messageId: string; ordinal: number };

/**
 * Applies a streaming assistant text update keyed by `${messageId}:${ordinal}`
 * so multi-part assistant responses (before/after tool calls) do not overwrite earlier parts.
 */
export function applyStreamingMessageUpdate(
  prev: readonly WidgetMessage[],
  update: StreamingTextUpdate,
): WidgetMessage[] {
  const entryId = `${update.messageId}:${update.ordinal}`;
  const idx = prev.findIndex((m) => m.id === entryId);
  if (idx === -1) {
    return [
      ...prev,
      {
        id: entryId,
        role: "assistant",
        text: update.type === "text_delta" ? update.delta : update.text,
        createdAt: Date.now(),
      },
    ];
  }
  return prev.map((msg, i) =>
    i === idx
      ? {
          ...msg,
          text:
            update.type === "text_delta"
              ? msg.text + update.delta
              : update.text,
        }
      : msg,
  );
}

export interface KeyFilterInput {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
}

export interface GhostAcceptResult {
  accepted: boolean;
  nextValue: string;
}

export interface WidgetRectInput {
  x: number;
  y: number;
  offsetWidth: number;
  offsetHeight: number;
  fallbackWidth: number;
  fallbackHeight: number;
}

/**
 * Computes an integer Wayland surface shape rect from layout coordinates and
 * untransformed `offsetWidth`/`offsetHeight` (ignoring CSS transform animations).
 */
export function computeWidgetShapeRect(input: WidgetRectInput): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const width =
    input.offsetWidth > 0 ? input.offsetWidth : input.fallbackWidth;
  const height =
    input.offsetHeight > 0 ? input.offsetHeight : input.fallbackHeight;
  return {
    x: Math.round(input.x),
    y: Math.round(input.y),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
  };
}

export interface MarkdownRenderOptions {
  sanitize?: (html: string) => string;
  copyLabel?: string;
}

/**
 * Returns true when a keydown during region selection represents a printable
 * single character without Ctrl/Alt/Meta modifiers or IME composition.
 */
export function shouldSkipSelectionForKey(event: KeyFilterInput): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) {
    return false;
  }

  const chars = Array.from(event.key);
  if (chars.length !== 1) {
    return false;
  }

  const codePoint = chars[0]?.codePointAt(0);
  if (codePoint === undefined) {
    return false;
  }

  // Reject ASCII control characters and DEL.
  return codePoint >= 0x20 && codePoint !== 0x7f;
}

/**
 * Accepts the ghost prompt suggestion only when the prompt input is empty
 * and a non-blank suggestion exists.
 */
export function acceptGhostSuggestion(
  inputValue: string,
  suggestion: string | null | undefined,
): GhostAcceptResult {
  if (inputValue.length > 0 || !suggestion) {
    return { accepted: false, nextValue: inputValue };
  }

  const trimmed = suggestion.trim();
  if (trimmed.length === 0) {
    return { accepted: false, nextValue: inputValue };
  }

  return { accepted: true, nextValue: trimmed };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Defensive fallback HTML sanitizer used when running in a non-DOM environment
 * (e.g. Node unit tests) where DOMPurify has no `window.document`.
 */
function fallbackSanitizeHtml(html: string): string {
  return html
    .replace(
      /<\s*(script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
      "",
    )
    .replace(/<\s*(script|style|iframe|object|embed|svg|math)\b[^>]*\/?>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(
      /\s+(href|src|xlink:href)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"']*\2/gi,
      ' $1="#"',
    );
}

function createMarkdownParser(copyLabel: string): Marked {
  const parser = new Marked({
    gfm: true,
    breaks: true,
  });

  parser.use({
    renderer: {
      code({ text, lang }: Tokens.Code): string {
        const cleanLang = (lang ?? "").trim().split(/\s+/)[0] ?? "";
        const safeLang = cleanLang.replace(/[^a-zA-Z0-9_+-]/g, "");
        const langClass = safeLang ? ` class="language-${safeLang}"` : "";
        const escapedLang = escapeHtml(safeLang || "code");
        const escapedCode = escapeHtml(text);
        const escapedCopyLabel = escapeHtml(copyLabel);

        return [
          '<div class="ts-code-block">',
          '<div class="ts-code-header">',
          `<span class="ts-code-lang">${escapedLang}</span>`,
          `<button type="button" class="ts-code-copy" data-copy-code="true">${escapedCopyLabel}</button>`,
          "</div>",
          `<pre><code${langClass}>${escapedCode}</code></pre>`,
          "</div>",
        ].join("");
      },
    },
  });

  return parser;
}

/**
 * Parses Markdown into HTML with code-block copy targets and sanitizes the result
 * using DOMPurify (or an injected/fallback sanitizer in non-DOM test environments).
 */
export function renderSafeMarkdown(
  markdown: string,
  options: MarkdownRenderOptions = {},
): string {
  if (!markdown.trim()) {
    return "";
  }

  const parser = createMarkdownParser(options.copyLabel ?? "Copy");
  const rawHtml = parser.parse(markdown, { async: false });

  if (options.sanitize) {
    return options.sanitize(rawHtml);
  }

  if (DOMPurify.isSupported && typeof DOMPurify.sanitize === "function") {
    return DOMPurify.sanitize(rawHtml, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form"],
    });
  }

  return fallbackSanitizeHtml(rawHtml);
}
