import { describe, expect, it, vi } from "vitest";
import type { OpenCodeClient, OpenCodeEvent, SessionCreateInput } from "@opencode/client";
import type { Endpoint } from "@opencode/client/service";
import { createDefaultConfig } from "../../config/schema.js";
import { OpenCodeBridge, type OpenCodeServiceAdapter } from "../bridge.js";
import type { MappedSessionUpdate } from "../types.js";

function createMockClient(overrides?: Partial<{
  providers: Array<{ id: string; name: string; activation: "auto" | "enabled" | "disabled" }>;
  credentials: Array<{ id: string; integrationID: string; label: string; active: boolean }>;
  models: Array<{ id: string; modelID: string; providerID: string; name: string }>;
  agents: Array<{ id: string; name: string; mode: string; hidden: boolean }>;
  events: AsyncIterable<OpenCodeEvent>;
}>) {
  const createSession = vi.fn(async (_input?: SessionCreateInput) => ({ id: "ses_123" }));
  const promptSession = vi.fn(async () => ({ id: "inbox_1" }));
  const updateSession = vi.fn(async () => undefined);
  const interruptSession = vi.fn(async () => ({ interrupted: true }));
  const contextSession = vi.fn(async () => []);
  const replyPermission = vi.fn(async () => undefined);
  const listProviders = vi.fn(async () => ({
    location: { directory: "/home/test" },
    data: overrides?.providers ?? [{ id: "anthropic", name: "Anthropic", activation: "enabled" }],
  }));
  const listCredentials = vi.fn(async () =>
    overrides?.credentials ?? [{ id: "cred_1", integrationID: "anthropic", label: "Key", active: true }],
  );
  const listModels = vi.fn(async () => ({
    location: { directory: "/home/test" },
    data: overrides?.models ?? [
      { id: "anthropic/claude-sonnet-4", modelID: "claude-sonnet-4", providerID: "anthropic", name: "Claude Sonnet 4" },
    ],
  }));
  const listAgents = vi.fn(async () => ({
    location: { directory: "/home/test" },
    data: overrides?.agents ?? [{ id: "build", name: "Build", mode: "primary", hidden: false }],
  }));
  const subscribe = vi.fn(async function* () {
    if (overrides?.events) {
      for await (const event of overrides.events) {
        yield event;
      }
    }
  });

  const client = {
    session: {
      create: createSession,
      prompt: promptSession,
      update: updateSession,
      interrupt: interruptSession,
      context: contextSession,
    },
    permission: {
      reply: replyPermission,
    },
    provider: {
      list: listProviders,
    },
    credential: {
      list: listCredentials,
    },
    model: {
      list: listModels,
    },
    agent: {
      list: listAgents,
    },
    event: {
      subscribe,
    },
  } as unknown as OpenCodeClient;

  return {
    client,
    spies: {
      createSession,
      promptSession,
      updateSession,
      interruptSession,
      contextSession,
      replyPermission,
      listProviders,
      listCredentials,
      listModels,
      listAgents,
      subscribe,
    },
  };
}

function createEventStreamController() {
  const queue: OpenCodeEvent[] = [];
  let waiting: ((result: IteratorResult<OpenCodeEvent>) => void) | null = null;
  let finished = false;

  const stream: AsyncIterable<OpenCodeEvent> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (queue.length > 0) {
            return Promise.resolve({ value: queue.shift()!, done: false });
          }
          if (finished) {
            return Promise.resolve({ value: undefined as never, done: true });
          }
          return new Promise<IteratorResult<OpenCodeEvent>>((resolve) => {
            waiting = resolve;
          });
        },
      };
    },
  };

  return {
    stream,
    push(event: OpenCodeEvent) {
      if (finished) return;
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ value: event, done: false });
      } else {
        queue.push(event);
      }
    },
    finish() {
      finished = true;
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ value: undefined as never, done: true });
      }
    },
  };
}

function createMockService(endpoint: Endpoint = { url: "http://127.0.0.1:4096" }): OpenCodeServiceAdapter {
  return {
    ensure: vi.fn(async () => endpoint),
    headers: vi.fn(() => ({ Authorization: "Basic dGVzdDp0ZXN0" })),
  };
}

describe("OpenCodeBridge", () => {
  it("calls Service.ensure(), creates triage session in workspaceDir with deny-all permissions and inline PNG, and unlocks on follow-up", async () => {
    const endpoint: Endpoint = {
      url: "http://127.0.0.1:4321",
      auth: { type: "basic", username: "opencode", password: "secret" },
    };
    const service = createMockService(endpoint);
    const { client, spies } = createMockClient();
    const makeClient = vi.fn(() => client);

    const bridge = new OpenCodeBridge({ service, makeClient });
    const state = await bridge.ensureConnected();

    expect(state).toEqual({ status: "connected", url: "http://127.0.0.1:4321" });
    expect(service.ensure).toHaveBeenCalledTimes(1);
    expect(makeClient).toHaveBeenCalledWith({
      baseUrl: "http://127.0.0.1:4321",
      headers: { Authorization: "Basic dGVzdDp0ZXN0" },
    });

    const config = createDefaultConfig("/home/tester");
    config.language = "tr";
    config.opencode.workspaceDir = "/home/tester/projects";
    config.opencode.agent = "build";
    config.opencode.model = { providerID: "anthropic", id: "claude-sonnet-4" };

    const { sessionId } = await bridge.startTriageSession({
      pngBase64: "iVBORw0KGgo=",
      config,
    });

    expect(sessionId).toBe("ses_123");
    expect(spies.createSession).toHaveBeenCalledWith({
      title: "Tux Select",
      agent: "build",
      model: { providerID: "anthropic", id: "claude-sonnet-4" },
      location: { directory: "/home/tester/projects" },
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
    });
    expect(spies.promptSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionID: "ses_123",
        files: [
          {
            uri: "data:image/png;base64,iVBORw0KGgo=",
            source: { type: "inline" },
            name: "selection.png",
          },
        ],
      }),
    );

    await bridge.sendFollowUp("ses_123", "Explain the error");
    expect(spies.updateSession).toHaveBeenCalledWith({
      sessionID: "ses_123",
      permissions: [],
    });
    expect(spies.promptSession).toHaveBeenLastCalledWith({
      sessionID: "ses_123",
      text: expect.stringMatching(
        /The visual triage step is complete[\s\S]*Explain the error/,
      ),
    });

    // Second follow-up does not need to re-clear permissions or repeat the triage override
    await bridge.sendFollowUp("ses_123", "Fix it");
    expect(spies.updateSession).toHaveBeenCalledTimes(1);
    expect(spies.promptSession).toHaveBeenLastCalledWith({
      sessionID: "ses_123",
      text: "Fix it",
    });
  });

  it("creates direct sessions with normal permissions and preserves user display text in getSessionMessages", async () => {
    const service = createMockService();
    const { client, spies } = createMockClient();
    spies.contextSession.mockResolvedValueOnce([
      {
        id: "msg_u1",
        type: "user",
        text: "Instruction wrapper...",
        metadata: { tuxSelectDisplayText: "Summarize this" },
        files: [{ uri: "data:image/png;base64,abc", mime: "image/png" }],
        time: { created: 100 },
      },
      {
        id: "msg_a1",
        type: "assistant",
        agent: "build",
        model: { providerID: "anthropic", id: "claude-sonnet-4" },
        content: [{ type: "text", text: "Here is the summary." }],
        time: { created: 200 },
      },
    ] as never);

    const bridge = new OpenCodeBridge({ service, makeClient: () => client });
    const config = createDefaultConfig("/home/tester");

    const { sessionId } = await bridge.startDirectSession({
      text: "Summarize this",
      pngBase64: "data:image/png;base64,abc",
      config,
    });

    expect(sessionId).toBe("ses_123");
    expect(spies.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        location: { directory: "/home/tester" },
      }),
    );
    expect(spies.createSession.mock.calls[0]?.[0]).not.toHaveProperty("permissions");
    expect(spies.promptSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionID: "ses_123",
        files: [
          {
            uri: "data:image/png;base64,abc",
            source: { type: "inline" },
            name: "selection.png",
          },
        ],
        metadata: { tuxSelectDisplayText: "Summarize this" },
      }),
    );

    const messages = await bridge.getSessionMessages("ses_123");
    expect(messages).toEqual([
      {
        id: "msg_u1",
        role: "user",
        text: "Summarize this",
        createdAt: 100,
        hasImage: true,
      },
      {
        id: "msg_a1",
        role: "assistant",
        text: "Here is the summary.",
        createdAt: 200,
      },
    ]);
  });

  it("maps ENOENT spawn failure to not_installed, connection errors to service_error, and empty providers/credentials to no_auth", async () => {
    const enoentErr = new Error("Failed to start server", {
      cause: Object.assign(new Error("spawn opencode ENOENT"), { code: "ENOENT" }),
    });
    const notInstalledBridge = new OpenCodeBridge({
      service: {
        ensure: vi.fn(async () => {
          throw enoentErr;
        }),
        headers: vi.fn(() => ({})),
      },
      makeClient: () => createMockClient().client,
    });
    expect(await notInstalledBridge.ensureConnected()).toEqual({
      status: "not_installed",
      message: expect.stringContaining("Failed to start server"),
    });

    const connErr = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:4096"), {
      code: "ECONNREFUSED",
    });
    const serviceErrorBridge = new OpenCodeBridge({
      service: {
        ensure: vi.fn(async () => {
          throw connErr;
        }),
        headers: vi.fn(() => ({})),
      },
      makeClient: () => createMockClient().client,
    });
    expect(await serviceErrorBridge.ensureConnected()).toEqual({
      status: "service_error",
      message: "connect ECONNREFUSED 127.0.0.1:4096",
    });

    const { client: noAuthClient } = createMockClient({
      providers: [],
      credentials: [],
    });
    const noAuthBridge = new OpenCodeBridge({
      service: createMockService(),
      makeClient: () => noAuthClient,
    });
    const noAuthState = await noAuthBridge.ensureConnected();
    expect(noAuthState.status).toBe("no_auth");

    // Cloud providers with activation "auto" + empty credentials must also return no_auth
    const { client: autoOnlyClient } = createMockClient({
      providers: [{ id: "openai", name: "OpenAI", activation: "auto" }],
      credentials: [],
    });
    const autoOnlyBridge = new OpenCodeBridge({
      service: createMockService(),
      makeClient: () => autoOnlyClient,
    });
    expect((await autoOnlyBridge.ensureConnected()).status).toBe("no_auth");

    // Explicitly enabled local providers without credentials should still connect
    const { client: localEnabledClient } = createMockClient({
      providers: [{ id: "ollama", name: "Ollama", activation: "enabled" }],
      credentials: [],
    });
    const localEnabledBridge = new OpenCodeBridge({
      service: createMockService(),
      makeClient: () => localEnabledClient,
    });
    expect((await localEnabledBridge.ensureConnected()).status).toBe("connected");
  });

  it("subscribes to SSE before calling session.prompt on startTriageSession and startDirectSession", async () => {
    const controller = createEventStreamController();
    const service = createMockService();
    const { client, spies } = createMockClient({ events: controller.stream });
    const callOrder: string[] = [];

    spies.subscribe.mockImplementation(async function* () {
      callOrder.push("event.subscribe");
      for await (const event of controller.stream) {
        yield event;
      }
    });

    spies.promptSession.mockImplementationOnce(async () => {
      callOrder.push("session.prompt:triage");
      controller.push({
        id: "e_early",
        created: 1,
        type: "session.execution.failed",
        data: {
          sessionID: "ses_123",
          error: { message: "Fast failure" },
        },
      } as OpenCodeEvent);
      return { id: "inbox_1" };
    });

    const bridge = new OpenCodeBridge({ service, makeClient: () => client });
    const triageUpdates: MappedSessionUpdate[] = [];
    const triageRes = await bridge.startTriageSession({
      pngBase64: "iVBORw0KGgo=",
      config: createDefaultConfig("/home/tester"),
      onUpdate: (u) => triageUpdates.push(u),
    });

    expect(callOrder).toEqual(["event.subscribe", "session.prompt:triage"]);
    await vi.waitFor(() => {
      expect(triageUpdates).toContainEqual({
        type: "activity",
        activity: { phase: "error", detail: "Fast failure" },
      });
    });
    triageRes.unsubscribe?.();

    const directController = createEventStreamController();
    callOrder.length = 0;
    spies.subscribe.mockImplementation(async function* () {
      callOrder.push("event.subscribe");
      for await (const event of directController.stream) {
        yield event;
      }
    });
    spies.promptSession.mockImplementationOnce(async () => {
      callOrder.push("session.prompt:direct");
      return { id: "inbox_2" };
    });

    const directRes = await bridge.startDirectSession({
      text: "Hello",
      config: createDefaultConfig("/home/tester"),
      onUpdate: () => {},
    });
    expect(callOrder).toEqual(["event.subscribe", "session.prompt:direct"]);
    directRes.unsubscribe?.();
    controller.finish();
    directController.finish();
  });

  it("unlocks triage permissions via unlockTriageSession even without sendFollowUp", async () => {
    const service = createMockService();
    const { client, spies } = createMockClient();
    const bridge = new OpenCodeBridge({ service, makeClient: () => client });

    const { sessionId } = await bridge.startTriageSession({
      pngBase64: "iVBORw0KGgo=",
      config: createDefaultConfig("/home/tester"),
    });

    await bridge.unlockTriageSession(sessionId);
    expect(spies.updateSession).toHaveBeenCalledTimes(1);
    expect(spies.updateSession).toHaveBeenCalledWith({
      sessionID: sessionId,
      permissions: [],
    });

    // Idempotent once unlocked
    await bridge.unlockTriageSession(sessionId);
    expect(spies.updateSession).toHaveBeenCalledTimes(1);
  });

  it("extracts clean triage summary instead of raw JSON when reopening a triage session", async () => {
    const service = createMockService();
    const { client, spies } = createMockClient();
    spies.contextSession.mockResolvedValueOnce([
      {
        id: "msg_triage_u",
        type: "user",
        text: "Internal triage prompt...",
        metadata: { tuxSelectInternal: true, tuxSelectKind: "triage" },
        time: { created: 100 },
      },
      {
        id: "msg_triage_a",
        type: "assistant",
        agent: "build",
        model: { providerID: "anthropic", id: "claude-sonnet-4" },
        content: [
          {
            type: "text",
            text: '{"summary":"TypeScript mismatch on line 42.","suggestion":"Fix the return type"}',
          },
        ],
        time: { created: 200 },
      },
      {
        id: "msg_follow_u",
        type: "user",
        text: "Show the fix",
        time: { created: 300 },
      },
      {
        id: "msg_follow_a",
        type: "assistant",
        agent: "build",
        model: { providerID: "anthropic", id: "claude-sonnet-4" },
        content: [{ type: "text", text: "Update the signature to `Promise<void>`." }],
        time: { created: 400 },
      },
    ] as never);

    const bridge = new OpenCodeBridge({ service, makeClient: () => client });
    const messages = await bridge.getSessionMessages("ses_triage");

    expect(messages).toEqual([
      {
        id: "msg_triage_a",
        role: "assistant",
        text: "TypeScript mismatch on line 42.",
        createdAt: 200,
      },
      {
        id: "msg_follow_u",
        role: "user",
        text: "Show the fix",
        createdAt: 300,
      },
      {
        id: "msg_follow_a",
        role: "assistant",
        text: "Update the signature to `Promise<void>`.",
        createdAt: 400,
      },
    ]);

    // Reopened triage sessions also override the JSON-only format on the next follow-up
    await bridge.sendFollowUp("ses_triage", "Keep going");
    expect(spies.promptSession).toHaveBeenLastCalledWith({
      sessionID: "ses_triage",
      text: expect.stringMatching(
        /The visual triage step is complete[\s\S]*Keep going/,
      ),
    });
  });

  it("interrupts active session and stops forwarding late SSE deltas after unsubscribe", async () => {
    const controller = createEventStreamController();
    const service = createMockService();
    const { client, spies } = createMockClient({ events: controller.stream });
    const bridge = new OpenCodeBridge({ service, makeClient: () => client });

    const updates: MappedSessionUpdate[] = [];
    const unsubscribe = bridge.subscribeSession("ses_123", (u) => updates.push(u));

    controller.push({
      id: "e1",
      created: 1,
      type: "session.text.delta",
      data: {
        sessionID: "ses_123",
        assistantMessageID: "m1",
        ordinal: 0,
        delta: "First ",
      },
    });

    await vi.waitFor(() => {
      expect(updates).toEqual([
        { type: "text_delta", delta: "First ", messageId: "m1", ordinal: 0 },
      ]);
    });

    await bridge.interrupt("ses_123");
    expect(spies.interruptSession).toHaveBeenCalledWith({ sessionID: "ses_123" });

    // Unsubscribe before a late SSE delta arrives
    unsubscribe();

    controller.push({
      id: "e2",
      created: 2,
      type: "session.text.delta",
      data: {
        sessionID: "ses_123",
        assistantMessageID: "m1",
        ordinal: 1,
        delta: "Late delta",
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.finish();

    expect(updates).toHaveLength(1);
  });

  it("replies to asked permissions by tracking request sessionID", async () => {
    const controller = createEventStreamController();
    const service = createMockService();
    const { client, spies } = createMockClient({ events: controller.stream });
    const bridge = new OpenCodeBridge({ service, makeClient: () => client });

    const updates: MappedSessionUpdate[] = [];
    const unsubscribe = bridge.subscribeSession("ses_123", (u) => updates.push(u));

    controller.push({
      id: "e1",
      created: 1,
      type: "permission.asked",
      data: {
        id: "perm_99",
        sessionID: "ses_123",
        action: "edit",
        resources: ["src/app.ts"],
      },
    });

    await vi.waitFor(() => {
      expect(updates).toHaveLength(1);
    });

    await bridge.replyPermission("perm_99", "allow");
    expect(spies.replyPermission).toHaveBeenCalledWith({
      sessionID: "ses_123",
      requestID: "perm_99",
      decision: "once",
    });

    await bridge.replyPermission("perm_100", "deny", "ses_123");
    expect(spies.replyPermission).toHaveBeenLastCalledWith({
      sessionID: "ses_123",
      requestID: "perm_100",
      decision: "reject",
    });

    unsubscribe();
    controller.finish();
  });

  it("lists models, agents, and providers", async () => {
    const service = createMockService();
    const { client } = createMockClient();
    const bridge = new OpenCodeBridge({ service, makeClient: () => client });

    const [models, agents, providers] = await Promise.all([
      bridge.listModels(),
      bridge.listAgents(),
      bridge.listProviders(),
    ]);

    expect(models).toHaveLength(1);
    expect(models[0]?.id).toBe("anthropic/claude-sonnet-4");
    expect(agents).toHaveLength(1);
    expect(agents[0]?.id).toBe("build");
    expect(providers).toHaveLength(1);
    expect(providers[0]?.id).toBe("anthropic");
  });

  it("retries a transient model error and empty catalog in the same workspace", async () => {
    vi.useFakeTimers();
    try {
      const { client, spies } = createMockClient();
      spies.listModels.mockRejectedValueOnce(new Error("Service still starting"));
      spies.listModels.mockResolvedValueOnce({ location: { directory: "/home/test" }, data: [] });
      const bridge = new OpenCodeBridge({ service: createMockService(), makeClient: () => client });
      await bridge.ensureConnected();
      const result = bridge.listModels("/home/test");
      await vi.advanceTimersByTimeAsync(1000);
      expect(await result).toHaveLength(1);
      expect(spies.listModels.mock.calls).toEqual(Array(3).fill([{ location: { directory: "/home/test" } }]));
    } finally {
      vi.useRealTimers();
    }
  });
});
