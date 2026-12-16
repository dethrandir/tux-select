import { describe, expect, it } from "vitest";
import type { OpenCodeEvent } from "@opencode/client";
import { mapOpenCodeEvent } from "../event-mapper.js";

const TARGET_SESSION = "ses_target";
const OTHER_SESSION = "ses_other";

function baseMeta() {
  return {
    id: "evt_1",
    created: 1700000000000,
  };
}

function durableMeta() {
  return {
    aggregateID: TARGET_SESSION,
    seq: 1,
    version: 1 as const,
  };
}

describe("mapOpenCodeEvent", () => {
  it("ignores events belonging to other sessionIDs", () => {
    const event: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.text.delta",
      data: {
        sessionID: OTHER_SESSION,
        assistantMessageID: "msg_1",
        ordinal: 0,
        delta: "wrong session",
      },
    };

    expect(mapOpenCodeEvent(event, TARGET_SESSION)).toBeNull();
  });

  it("ignores global events without a matching sessionID", () => {
    const event: OpenCodeEvent = {
      ...baseMeta(),
      type: "server.connected",
      data: {
        version: "2.5.1",
      },
    } as unknown as OpenCodeEvent;

    expect(mapOpenCodeEvent(event, TARGET_SESSION)).toBeNull();
  });

  it("maps session.reasoning.started to thinking activity", () => {
    const event: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.reasoning.started",
      durable: durableMeta(),
      data: {
        sessionID: TARGET_SESSION,
        assistantMessageID: "msg_1",
        ordinal: 0,
      },
    };

    expect(mapOpenCodeEvent(event, TARGET_SESSION)).toEqual({
      type: "activity",
      activity: { phase: "thinking" },
    });
  });

  it("maps session.tool.input.started and session.tool.called to tool activity", () => {
    const toolNames = new Map<string, string>();
    const started: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.tool.input.started",
      durable: durableMeta(),
      data: {
        sessionID: TARGET_SESSION,
        assistantMessageID: "msg_1",
        id: "call_1",
        name: "read",
      },
    };

    expect(mapOpenCodeEvent(started, TARGET_SESSION, toolNames)).toEqual({
      type: "activity",
      activity: { phase: "tool", detail: "read" },
    });

    toolNames.set("call_1", "read");
    const called: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.tool.called",
      durable: durableMeta(),
      data: {
        sessionID: TARGET_SESSION,
        assistantMessageID: "msg_1",
        id: "call_1",
        input: { path: "README.md" },
        executed: false,
      },
    };

    expect(mapOpenCodeEvent(called, TARGET_SESSION, toolNames)).toEqual({
      type: "activity",
      activity: { phase: "tool", detail: "read" },
    });
  });

  it("maps session.skill.activated to skill activity", () => {
    const event: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.skill.activated",
      durable: durableMeta(),
      data: {
        sessionID: TARGET_SESSION,
        id: "skill_1",
        name: "brainstorming",
        text: "Skill content",
      },
    };

    expect(mapOpenCodeEvent(event, TARGET_SESSION)).toEqual({
      type: "activity",
      activity: { phase: "skill", detail: "brainstorming" },
    });
  });

  it("maps session.text.delta to text_delta update", () => {
    const event: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.text.delta",
      data: {
        sessionID: TARGET_SESSION,
        assistantMessageID: "msg_1",
        ordinal: 2,
        delta: "Hello ",
      },
    };

    expect(mapOpenCodeEvent(event, TARGET_SESSION)).toEqual({
      type: "text_delta",
      delta: "Hello ",
      messageId: "msg_1",
      ordinal: 2,
    });
  });

  it("maps permission.asked to permission update", () => {
    const event: OpenCodeEvent = {
      ...baseMeta(),
      type: "permission.asked",
      data: {
        id: "perm_1",
        sessionID: TARGET_SESSION,
        action: "bash",
        resources: ["rm -rf /tmp/test"],
        message: "Run shell command",
      },
    };

    expect(mapOpenCodeEvent(event, TARGET_SESSION)).toEqual({
      type: "permission",
      permission: {
        id: "perm_1",
        action: "bash",
        resource: "rm -rf /tmp/test",
        description: "Run shell command",
      },
    });
  });

  it("maps session.idle and session.execution.succeeded to idle activity", () => {
    const idleEvent: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.idle",
      data: {
        sessionID: TARGET_SESSION,
      },
    };
    const succeededEvent: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.execution.succeeded",
      durable: durableMeta(),
      data: {
        sessionID: TARGET_SESSION,
      },
    };

    expect(mapOpenCodeEvent(idleEvent, TARGET_SESSION)).toEqual({
      type: "activity",
      activity: { phase: "idle" },
    });
    expect(mapOpenCodeEvent(succeededEvent, TARGET_SESSION)).toEqual({
      type: "activity",
      activity: { phase: "idle" },
    });
  });

  it("maps session.execution.failed to error activity", () => {
    const event: OpenCodeEvent = {
      ...baseMeta(),
      type: "session.execution.failed",
      durable: durableMeta(),
      data: {
        sessionID: TARGET_SESSION,
        error: {
          type: "api_error",
          message: "Rate limit exceeded",
        },
      },
    };

    expect(mapOpenCodeEvent(event, TARGET_SESSION)).toEqual({
      type: "activity",
      activity: { phase: "error", detail: "Rate limit exceeded" },
    });
  });
});
