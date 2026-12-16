import type { OpenCodeEvent } from "@opencode/client";
import type { MappedSessionUpdate } from "./types.js";

function getEventSessionId(event: OpenCodeEvent): string | null {
  const data = event.data as Record<string, unknown> | undefined;
  if (data && typeof data.sessionID === "string") {
    return data.sessionID;
  }
  return null;
}

function getOptionalToolName(data: Record<string, unknown>): string | undefined {
  return typeof data.name === "string" && data.name.length > 0 ? data.name : undefined;
}

/**
 * Maps a raw OpenCode v2 SSE event belonging to `targetSessionId` into a UI-ready update,
 * returning `null` for events from other sessions or non-display lifecycle events.
 */
export function mapOpenCodeEvent(
  event: OpenCodeEvent,
  targetSessionId: string,
  toolNamesById?: ReadonlyMap<string, string>,
): MappedSessionUpdate | null {
  const sessionId = getEventSessionId(event);
  if (sessionId !== targetSessionId) {
    return null;
  }

  switch (event.type) {
    case "session.reasoning.started":
      return {
        type: "activity",
        activity: { phase: "thinking" },
      };

    case "session.tool.input.started":
      return {
        type: "activity",
        activity: { phase: "tool", detail: event.data.name },
      };

    case "session.tool.called": {
      const toolName =
        toolNamesById?.get(event.data.id) ??
        getOptionalToolName(event.data as unknown as Record<string, unknown>) ??
        event.data.id;
      return {
        type: "activity",
        activity: { phase: "tool", detail: toolName },
      };
    }

    case "session.skill.activated":
      return {
        type: "activity",
        activity: { phase: "skill", detail: event.data.name },
      };

    case "session.text.started":
      return {
        type: "activity",
        activity: { phase: "streaming" },
      };

    case "session.text.delta":
      return {
        type: "text_delta",
        delta: event.data.delta,
        messageId: event.data.assistantMessageID,
        ordinal: event.data.ordinal,
      };

    case "session.text.ended":
      return {
        type: "text_ended",
        text: event.data.text,
        messageId: event.data.assistantMessageID,
        ordinal: event.data.ordinal,
      };

    case "permission.asked":
      return {
        type: "permission",
        permission: {
          id: event.data.id,
          action: event.data.action,
          resource: event.data.resources.join(", "),
          ...(event.data.message ? { description: event.data.message } : {}),
        },
      };

    case "session.idle":
    case "session.execution.succeeded":
    case "session.execution.interrupted":
      return {
        type: "activity",
        activity: { phase: "idle" },
      };

    case "session.execution.failed":
      return {
        type: "activity",
        activity: { phase: "error", detail: event.data.error.message },
      };

    default:
      return null;
  }
}
