import {
  OpenCode,
  type AgentInfo,
  type ModelInfo,
  type OpenCodeClient,
  type OpenCodeEvent,
  type PermissionReplyInput,
  type ProviderInfo,
  type SessionCreateInput,
  type SessionMessageInfo,
} from "@opencode/client";
import { Service, type Endpoint, type EnsureOptions } from "@opencode/client/service";
import type { AppConfig } from "../config/schema.js";
import { detectOpenCodeInstall } from "../handoff/detector.js";
import { resolveAppLanguage } from "../i18n/index.js";
import { mapOpenCodeEvent } from "./event-mapper.js";
import {
  buildDirectPromptInstruction,
  buildPostTriagePromptInstruction,
  buildTriagePrompt,
} from "./prompts.js";
import { parseTriageResponse } from "./triage-parser.js";
import type { ConnectionState, MappedSessionUpdate, WidgetMessage, WidgetMessageTool } from "./types.js";

export type OpenCodeClientOptions = Parameters<typeof OpenCode.make>[0];

export interface OpenCodeServiceAdapter {
  ensure(options?: EnsureOptions): Promise<Endpoint>;
  headers(endpoint: Endpoint): RequestInit["headers"] | undefined;
}

export interface OpenCodeBridgeOptions {
  service?: OpenCodeServiceAdapter;
  makeClient?: (options: OpenCodeClientOptions) => OpenCodeClient;
  ensureOptions?: EnsureOptions;
}

const READ_ONLY_TRIAGE_PERMISSIONS: NonNullable<SessionCreateInput["permissions"]> = [
  { action: "*", resource: "*", effect: "deny" },
];

function toPngDataUri(pngBase64: string): string {
  if (pngBase64.startsWith("data:")) {
    return pngBase64;
  }
  return `data:image/png;base64,${pngBase64}`;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function isNotInstalledError(error: unknown): boolean {
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || seen.has(current)) {
      continue;
    }
    seen.add(current);

    const record = current as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    if (record.code === "ENOENT") {
      return true;
    }
    if (
      typeof record.message === "string" &&
      /\bENOENT\b|command not found|not installed/i.test(record.message)
    ) {
      return true;
    }
    if (record.cause !== undefined) {
      queue.push(record.cause);
    }
    if (Array.isArray(record.errors)) {
      queue.push(...record.errors);
    }
  }

  return false;
}

function mapMessageToWidget(
  message: SessionMessageInfo,
  options?: { parseTriageSummary?: boolean },
): WidgetMessage | null {
  if (message.type === "user") {
    const metadata = message.metadata as Record<string, unknown> | undefined;
    if (metadata?.tuxSelectInternal === true) {
      return null;
    }
    const displayText =
      typeof metadata?.tuxSelectDisplayText === "string"
        ? metadata.tuxSelectDisplayText
        : message.text;
    const hasImage = Boolean(message.files && message.files.length > 0);
    return {
      id: message.id,
      role: "user",
      text: displayText,
      createdAt: message.time.created,
      ...(hasImage ? { hasImage: true } : {}),
    };
  }

  if (message.type === "assistant") {
    const textParts: string[] = [];
    const tools: WidgetMessageTool[] = [];

    for (const part of message.content) {
      if (part.type === "text") {
        textParts.push(part.text);
      } else if (part.type === "tool") {
        tools.push({
          id: part.id,
          name: part.name,
          status: part.state.status,
        });
      }
    }

    const joinedText = textParts.join("\n");
    const displayText = options?.parseTriageSummary
      ? parseTriageResponse(joinedText).summary
      : joinedText;

    return {
      id: message.id,
      role: "assistant",
      text: displayText,
      createdAt: message.time.created,
      ...(tools.length > 0 ? { tools } : {}),
      ...(message.error ? { error: message.error.message } : {}),
    };
  }

  return null;
}

/**
 * Manages the connection to the local OpenCode v2 background service, session lifecycle,
 * permission unlocking after triage, and filtered SSE event subscriptions.
 */
export class OpenCodeBridge {
  private readonly service: OpenCodeServiceAdapter;
  private readonly makeClient: (options: OpenCodeClientOptions) => OpenCodeClient;
  private readonly ensureOptions?: EnsureOptions;

  private client: OpenCodeClient | null = null;
  private endpoint: Endpoint | null = null;
  private readonly triageLockedSessions = new Set<string>();
  private readonly triageOriginSessions = new Set<string>();
  private readonly permissionSessionMap = new Map<string, string>();

  constructor(options: OpenCodeBridgeOptions = {}) {
    this.service = options.service ?? Service;
    this.makeClient = options.makeClient ?? OpenCode.make;
    this.ensureOptions = options.ensureOptions;
  }

  async ensureConnected(): Promise<ConnectionState> {
    let endpoint: Endpoint;
    try {
      let ensureOptions = this.ensureOptions;
      if (!ensureOptions?.command) {
        const detected = await detectOpenCodeInstall();
        if (detected.cliPath) {
          ensureOptions = {
            ...ensureOptions,
            command: [detected.cliPath, "serve", "--service"],
          };
        }
      }
      endpoint = await this.service.ensure(ensureOptions);
    } catch (error) {
      const message = getErrorMessage(error);
      if (isNotInstalledError(error)) {
        this.client = null;
        this.endpoint = null;
        return { status: "not_installed", message };
      }
      this.client = null;
      this.endpoint = null;
      return { status: "service_error", message };
    }

    const client = this.makeClient({
      baseUrl: endpoint.url,
      headers: this.service.headers(endpoint),
    });

    try {
      const [providersResult, credentialsResult] = await Promise.all([
        client.provider.list(),
        client.credential.list(),
      ]);

      const hasUsableProvider = providersResult.data.some((p) => p.activation === "enabled");
      const hasActiveCredential = credentialsResult.some((c) => c.active);

      if (!hasUsableProvider && !hasActiveCredential) {
        this.endpoint = null;
        this.client = null;
        return {
          status: "no_auth",
          message: "No active OpenCode providers or credentials configured.",
        };
      }

      this.endpoint = endpoint;
      this.client = client;
      return { status: "connected", url: endpoint.url };
    } catch (error) {
      this.client = null;
      this.endpoint = null;
      return { status: "service_error", message: getErrorMessage(error) };
    }
  }

  private async requireClient(): Promise<OpenCodeClient> {
    if (this.client) {
      return this.client;
    }

    const state = await this.ensureConnected();
    if (state.status !== "connected") {
      throw new Error(state.message);
    }
    if (!this.client) {
      throw new Error("OpenCode client is not initialized");
    }
    return this.client;
  }

  async listModels(directory?: string): Promise<ModelInfo[]> {
    const client = await this.requireClient();
    const scope = directory ? { location: { directory } } : undefined;
    // A connected service can return before its model catalog is populated.
    for (const delayMs of [250, 750, 1500]) {
      const result = await client.model.list(scope).catch(() => null);
      if (result?.data.length) return result.data;
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
    return (await client.model.list(scope)).data;
  }

  async listAgents(directory?: string): Promise<AgentInfo[]> {
    const client = await this.requireClient();
    const res = await client.agent.list(
      directory ? { location: { directory } } : undefined,
    );
    return res.data;
  }

  async listProviders(directory?: string): Promise<ProviderInfo[]> {
    const client = await this.requireClient();
    const res = await client.provider.list(
      directory ? { location: { directory } } : undefined,
    );
    return res.data;
  }

  async startTriageSession(input: {
    pngBase64: string;
    config: AppConfig;
    onUpdate?: (update: MappedSessionUpdate) => void;
  }): Promise<{ sessionId: string; unsubscribe?: () => void }> {
    const client = await this.requireClient();
    const lang = resolveAppLanguage(input.config.language);

    const session = await client.session.create({
      title: "Tux Select",
      ...(input.config.opencode.agent ? { agent: input.config.opencode.agent } : {}),
      ...(input.config.opencode.model ? { model: input.config.opencode.model } : {}),
      location: { directory: input.config.opencode.workspaceDir },
      permissions: READ_ONLY_TRIAGE_PERMISSIONS,
    });

    this.triageLockedSessions.add(session.id);
    this.triageOriginSessions.add(session.id);

    let unsubscribe: (() => void) | undefined;
    if (input.onUpdate) {
      const sub = this.subscribeSessionInternal(session.id, input.onUpdate);
      unsubscribe = sub.unsubscribe;
      await sub.ready;
    }

    try {
      await client.session.prompt({
        sessionID: session.id,
        text: buildTriagePrompt(lang),
        files: [
          {
            uri: toPngDataUri(input.pngBase64),
            source: { type: "inline" },
            name: "selection.png",
          },
        ],
        metadata: {
          tuxSelectInternal: true,
          tuxSelectKind: "triage",
        },
      });
    } catch (error) {
      unsubscribe?.();
      throw error;
    }

    return {
      sessionId: session.id,
      ...(unsubscribe ? { unsubscribe } : {}),
    };
  }

  async startDirectSession(input: {
    text: string;
    pngBase64?: string;
    config: AppConfig;
    onUpdate?: (update: MappedSessionUpdate) => void;
  }): Promise<{ sessionId: string; unsubscribe?: () => void }> {
    const client = await this.requireClient();
    const lang = resolveAppLanguage(input.config.language);
    const trimmedTitle = input.text.trim().slice(0, 60);

    const session = await client.session.create({
      title: trimmedTitle || "Tux Select",
      ...(input.config.opencode.agent ? { agent: input.config.opencode.agent } : {}),
      ...(input.config.opencode.model ? { model: input.config.opencode.model } : {}),
      location: { directory: input.config.opencode.workspaceDir },
    });

    let unsubscribe: (() => void) | undefined;
    if (input.onUpdate) {
      const sub = this.subscribeSessionInternal(session.id, input.onUpdate);
      unsubscribe = sub.unsubscribe;
      await sub.ready;
    }

    const instruction = buildDirectPromptInstruction(lang);
    try {
      await client.session.prompt({
        sessionID: session.id,
        text: `${instruction}\n\n${input.text}`,
        ...(input.pngBase64
          ? {
              files: [
                {
                  uri: toPngDataUri(input.pngBase64),
                  source: { type: "inline" as const },
                  name: "selection.png",
                },
              ],
            }
          : {}),
        metadata: {
          tuxSelectDisplayText: input.text,
        },
      });
    } catch (error) {
      unsubscribe?.();
      throw error;
    }

    return {
      sessionId: session.id,
      ...(unsubscribe ? { unsubscribe } : {}),
    };
  }

  /**
   * Clears read-only deny-all triage permissions on a session so subsequent
   * follow-up prompts or OpenCode handoffs can use tools normally.
   */
  async unlockTriageSession(sessionId: string): Promise<void> {
    if (!this.triageLockedSessions.has(sessionId)) {
      return;
    }
    const client = await this.requireClient();
    if (typeof client.session.update === "function") {
      await client.session.update({
        sessionID: sessionId,
        permissions: [],
      });
    }
    this.triageLockedSessions.delete(sessionId);
  }

  async sendFollowUp(
    sessionId: string,
    text: string,
    pngBase64?: string,
  ): Promise<void> {
    const wasTriageSession = this.triageOriginSessions.delete(sessionId);
    await this.unlockTriageSession(sessionId);
    const client = await this.requireClient();

    await client.session.prompt({
      sessionID: sessionId,
      text: wasTriageSession
        ? `${buildPostTriagePromptInstruction()}\n\n${text}`
        : text,
      ...(pngBase64
        ? {
            files: [
              {
                uri: toPngDataUri(pngBase64),
                source: { type: "inline" as const },
                name: "selection.png",
              },
            ],
          }
        : {}),
    });
  }

  async interrupt(sessionId: string): Promise<void> {
    const client = await this.requireClient();
    await client.session.interrupt({ sessionID: sessionId });
  }

  async replyPermission(
    permissionId: string,
    decision: "allow" | "deny",
    sessionId?: string,
  ): Promise<void> {
    const client = await this.requireClient();
    const resolvedSessionId = sessionId ?? this.permissionSessionMap.get(permissionId);
    if (!resolvedSessionId) {
      throw new Error(`Unknown session for permission request ${permissionId}`);
    }

    const mappedDecision: PermissionReplyInput["decision"] =
      decision === "allow" ? "once" : "reject";

    await client.permission.reply({
      sessionID: resolvedSessionId,
      requestID: permissionId,
      decision: mappedDecision,
    });
    this.permissionSessionMap.delete(permissionId);
  }

  async getSessionMessages(sessionId: string): Promise<WidgetMessage[]> {
    const client = await this.requireClient();
    const messages = await client.session.context({ sessionID: sessionId });
    const mapped: WidgetMessage[] = [];
    let nextAssistantIsTriage = false;

    for (const msg of messages) {
      if (msg.type === "user") {
        const metadata = msg.metadata as Record<string, unknown> | undefined;
        nextAssistantIsTriage = metadata?.tuxSelectKind === "triage";
        if (nextAssistantIsTriage) {
          this.triageOriginSessions.add(sessionId);
        }
        const widgetMsg = mapMessageToWidget(msg);
        if (widgetMsg) {
          mapped.push(widgetMsg);
        }
        continue;
      }

      if (msg.type === "assistant") {
        const widgetMsg = mapMessageToWidget(msg, {
          parseTriageSummary: nextAssistantIsTriage,
        });
        nextAssistantIsTriage = false;
        if (widgetMsg) {
          mapped.push(widgetMsg);
        }
        continue;
      }

      nextAssistantIsTriage = false;
      const widgetMsg = mapMessageToWidget(msg);
      if (widgetMsg) {
        mapped.push(widgetMsg);
      }
    }

    return mapped;
  }

  private subscribeSessionInternal(
    sessionId: string,
    onUpdate: (update: MappedSessionUpdate) => void,
    options?: { emitErrorOnInitFailure?: boolean },
  ): { unsubscribe: () => void; ready: Promise<void> } {
    const controller = new AbortController();
    let closed = false;
    const toolNamesById = new Map<string, string>();

    let resolveReady!: () => void;
    let rejectReady!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    let readySettled = false;
    const settleReady = () => {
      if (!readySettled) {
        readySettled = true;
        resolveReady();
      }
    };

    const run = async () => {
      let iterator: AsyncIterator<OpenCodeEvent> | undefined;
      try {
        const client = await this.requireClient();
        if (closed || controller.signal.aborted) {
          settleReady();
          return;
        }

        const stream = client.event.subscribe({
          signal: controller.signal,
        });
        iterator = stream[Symbol.asyncIterator]();
        let nextPromise = iterator.next();
        settleReady();

        while (!closed && !controller.signal.aborted) {
          const { value: event, done } = await nextPromise;
          if (done || closed || controller.signal.aborted) {
            break;
          }

          if (
            event.type === "session.tool.input.started" &&
            event.data.sessionID === sessionId
          ) {
            toolNamesById.set(event.data.id, event.data.name);
          }

          if (
            event.type === "permission.asked" &&
            event.data.sessionID === sessionId
          ) {
            this.permissionSessionMap.set(event.data.id, sessionId);
          }

          const mapped = mapOpenCodeEvent(event, sessionId, toolNamesById);
          if (mapped) {
            if (closed || controller.signal.aborted) {
              break;
            }
            onUpdate(mapped);
          }

          nextPromise = iterator.next();
        }
      } catch (error) {
        if (!readySettled) {
          readySettled = true;
          if (options?.emitErrorOnInitFailure) {
            resolveReady();
            if (!closed && !controller.signal.aborted) {
              onUpdate({
                type: "activity",
                activity: { phase: "error", detail: getErrorMessage(error) },
              });
            }
            return;
          }
          rejectReady(error);
          return;
        }
        if (closed || controller.signal.aborted) {
          return;
        }
        onUpdate({
          type: "activity",
          activity: { phase: "error", detail: getErrorMessage(error) },
        });
      } finally {
        if (closed || controller.signal.aborted) {
          void iterator?.return?.().catch(() => {});
        }
      }
    };

    void run();

    const unsubscribe = () => {
      closed = true;
      controller.abort();
      settleReady();
    };

    return { unsubscribe, ready };
  }

  subscribeSession(
    sessionId: string,
    onUpdate: (update: MappedSessionUpdate) => void,
  ): () => void {
    const { unsubscribe, ready } = this.subscribeSessionInternal(
      sessionId,
      onUpdate,
      { emitErrorOnInitFailure: true },
    );
    void ready.catch(() => {});
    return unsubscribe;
  }

  getEndpointUrl(): string | null {
    return this.endpoint?.url ?? null;
  }
}
