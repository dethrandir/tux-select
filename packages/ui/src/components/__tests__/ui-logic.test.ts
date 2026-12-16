import { describe, expect, it } from "vitest";
import {
  acceptGhostSuggestion,
  applyStreamingMessageUpdate,
  computeWidgetShapeRect,
  renderSafeMarkdown,
  shouldSkipSelectionForKey,
} from "../../utils/ui-logic.js";

describe("shouldSkipSelectionForKey", () => {
  it("triggers skip-to-prompt for printable single characters", () => {
    expect(shouldSkipSelectionForKey({ key: "a" })).toBe(true);
    expect(shouldSkipSelectionForKey({ key: "A", shiftKey: true })).toBe(true);
    expect(shouldSkipSelectionForKey({ key: "7" })).toBe(true);
    expect(shouldSkipSelectionForKey({ key: "?" })).toBe(true);
    expect(shouldSkipSelectionForKey({ key: "ğ" })).toBe(true);
    expect(shouldSkipSelectionForKey({ key: " " })).toBe(true);
  });

  it("ignores Ctrl, Alt, and Meta key combinations", () => {
    expect(shouldSkipSelectionForKey({ key: "c", ctrlKey: true })).toBe(false);
    expect(shouldSkipSelectionForKey({ key: "a", altKey: true })).toBe(false);
    expect(shouldSkipSelectionForKey({ key: "k", metaKey: true })).toBe(false);
  });

  it("ignores bare modifier, navigation, IME composition, and Escape keys", () => {
    const ignoredKeys = [
      "Shift",
      "CapsLock",
      "Control",
      "Alt",
      "Meta",
      "Escape",
      "Enter",
      "Tab",
      "Backspace",
      "ArrowUp",
      "F5",
      "Dead",
    ];
    for (const key of ignoredKeys) {
      expect(shouldSkipSelectionForKey({ key })).toBe(false);
    }
    expect(shouldSkipSelectionForKey({ key: "a", isComposing: true })).toBe(false);
  });
});

describe("acceptGhostSuggestion", () => {
  it("fills the suggestion when input is empty and suggestion exists", () => {
    expect(acceptGhostSuggestion("", "  Explain this stack trace  ")).toEqual({
      accepted: true,
      nextValue: "Explain this stack trace",
    });
  });

  it("does not overwrite existing input text", () => {
    expect(acceptGhostSuggestion("Why is", "Explain this stack trace")).toEqual({
      accepted: false,
      nextValue: "Why is",
    });
    expect(acceptGhostSuggestion(" ", "Explain this stack trace")).toEqual({
      accepted: false,
      nextValue: " ",
    });
  });

  it("does nothing when suggestion is null or blank", () => {
    expect(acceptGhostSuggestion("", null)).toEqual({
      accepted: false,
      nextValue: "",
    });
    expect(acceptGhostSuggestion("", "   ")).toEqual({
      accepted: false,
      nextValue: "",
    });
  });
});

describe("renderSafeMarkdown", () => {
  it("strips script tags, event handlers, and javascript URLs", () => {
    const unsafe = [
      "Hello **world**",
      "",
      '<script>alert("xss")</script>',
      '<img src="x" onerror="alert(1)" />',
      '<a href="javascript:alert(2)">bad link</a>',
    ].join("\n");

    const html = renderSafeMarkdown(unsafe);
    expect(html).toContain("<strong>world</strong>");
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/javascript:/i);
  });

  it("preserves fenced code blocks and attaches copy targets", () => {
    const md = [
      "Run this:",
      "",
      "```bash",
      "ls -la",
      "```",
    ].join("\n");

    const html = renderSafeMarkdown(md);
    expect(html).toContain("<pre>");
    expect(html).toContain("<code");
    expect(html).toContain("ls -la");
    expect(html).toContain('data-copy-code="true"');
  });

  it("supports an injected sanitizer implementation", () => {
    const html = renderSafeMarkdown("`ok`", {
      sanitize: (raw) => raw.replace("ok", "sanitized"),
    });
    expect(html).toContain("sanitized");
  });
});

describe("computeWidgetShapeRect", () => {
  it("uses untransformed offset dimensions and rounds coordinates", () => {
    expect(
      computeWidgetShapeRect({
        x: 120.4,
        y: 84.6,
        offsetWidth: 420,
        offsetHeight: 196,
        fallbackWidth: 420,
        fallbackHeight: 180,
      }),
    ).toEqual({
      x: 120,
      y: 85,
      width: 420,
      height: 196,
    });
  });

  it("falls back to default dimensions when layout size is zero", () => {
    expect(
      computeWidgetShapeRect({
        x: 24,
        y: 36,
        offsetWidth: 0,
        offsetHeight: 0,
        fallbackWidth: 420,
        fallbackHeight: 180,
      }),
    ).toEqual({
      x: 24,
      y: 36,
      width: 420,
      height: 180,
    });
  });
});

describe("applyStreamingMessageUpdate", () => {
  it("keys streaming assistant messages by messageId and ordinal so later parts do not overwrite earlier parts", () => {
    let messages = applyStreamingMessageUpdate([], {
      type: "text_delta",
      messageId: "msg-1",
      ordinal: 0,
      delta: "Checking file...",
    });
    messages = applyStreamingMessageUpdate(messages, {
      type: "text_ended",
      messageId: "msg-1",
      ordinal: 0,
      text: "Checking file...",
    });
    messages = applyStreamingMessageUpdate(messages, {
      type: "text_delta",
      messageId: "msg-1",
      ordinal: 1,
      delta: "Found ",
    });
    messages = applyStreamingMessageUpdate(messages, {
      type: "text_delta",
      messageId: "msg-1",
      ordinal: 1,
      delta: "the bug.",
    });

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      id: "msg-1:0",
      role: "assistant",
      text: "Checking file...",
    });
    expect(messages[1]).toMatchObject({
      id: "msg-1:1",
      role: "assistant",
      text: "Found the bug.",
    });
  });
});
