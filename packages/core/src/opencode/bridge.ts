import {
  OpenCode,
  type AgentInfo,
  type ModelInfo,
  type OpenCodeClient,
  type PermissionReplyInput,
  type ProviderInfo,
  type SessionCreateInput,
  type SessionMessageInfo,
} from "@opencode/client";
import { Service, type Endpoint, type EnsureOptions } from "@opencode/client/service";
import type { AppConfig } from "../config/schema.js";
import { resolveAppLanguage } from "../i18n/index.js";
import { mapOpenCodeEvent } from "./event-mapper.js";
import { buildDirectPromptInstruction, buildTriagePrompt } from "./prompts.js";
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

function mapMessageToWidget(message: SessionMessageInfo): WidgetMessage | null {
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

    return {
      id: message.id,
      role: "assistant",
      text: textParts.join("\n"),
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
  private readonly permissionSessionMap = new Map<string, string>();

  constructor(options: OpenCodeBridgeOptions = {}) {
    this.service = options.service ?? Service;
    this.makeClient = options.makeClient ?? OpenCode.make;
    this.ensureOptions = options.ensureOptions;
  }

  async ensureConnected(): Promise<ConnectionState> {
    let endpoint: Endpoint;
    try {
      endpoint = await this.service.ensure(this.ensureOptions);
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

      const hasUsableProvider = providersResult.data.some((p) => p.activation !== "disabled");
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
    const res = await client.model.list(
      directory ? { location: { directory } } : undefined,
    );
    return res.data;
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
  }): Promise<{ sessionId: string }> {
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

    return { sessionId: session.id };
  }

  async startDirectSession(input: {
    text: string;
    pngBase64?: string;
    config: AppConfig;
  }): Promise<{ sessionId: string }> {
    const client = await this.requireClient();
    const lang = resolveAppLanguage(input.config.language);
    const trimmedTitle = input.text.trim().slice(0, 60);

    const session = await client.session.create({
      title: trimmedTitle || "Tux Select",
      ...(input.config.opencode.agent ? { agent: input.config.opencode.agent } : {}),
      ...(input.config.opencode.model ? { model: input.config.opencode.model } : {}),
      location: { directory: input.config.opencode.workspaceDir },
    });

    const instruction = buildDirectPromptInstruction(lang);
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

    return { sessionId: session.id };
  }

  async sendFollowUp(sessionId: string, text: string): Promise<void> {
    const client = await this.requireClient();

    if (this.triageLockedSessions.has(sessionId)) {
      if (typeof client.session.update === "function") {
        await client.session.update({
          sessionID: sessionId,
          permissions: [],
        });
      }
      this.triageLockedSessions.delete(sessionId);
    }

    await client.session.prompt({
      sessionID: sessionId,
      text,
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

    for (const msg of messages) {
      const widgetMsg = mapMessageToWidget(msg);
      if (widgetMsg) {
        mapped.push(widgetMsg);
      }
    }

    return mapped;
  }

  subscribeSession(
    sessionId: string,
    onUpdate: (update: MappedSessionUpdate) => void,
  ): () => void {
    const controller = new AbortController();
    let closed = false;
    const toolNamesById = new Map<string, string>();

    const run = async () => {
      try {
        const client = await this.requireClient();
        if (closed || controller.signal.aborted) {
          return;
        }

        const stream = client.event.subscribe({
          signal: controller.signal,
        });

        for await (const event of stream) {
          if (closed || controller.signal.aborted) {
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
        }
      } catch (error) {
        if (closed || controller.signal.aborted) {
          return;
        }
        onUpdate({
          type: "activity",
          activity: { phase: "error", detail: getErrorMessage(error) },
        });
      }
    };

    void run();

    return () => {
      closed = true;
      controller.abort();
    };
  }

  getEndpointUrl(): string | null {
    return this.endpoint?.url ?? null;
  }
}
