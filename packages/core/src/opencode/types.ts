export type AgentActivityPhase =
  | "connecting"
  | "thinking"
  | "tool"
  | "skill"
  | "streaming"
  | "permission"
  | "idle"
  | "error";

export interface AgentActivity {
  phase: AgentActivityPhase;
  detail?: string;
}

export interface TriageResult {
  summary: string;
  suggestion: string | null;
}

export type ConnectionState =
  | { status: "connected"; url: string }
  | { status: "not_installed" | "service_error" | "no_auth"; message: string };

export interface PendingPermission {
  id: string;
  action: string;
  resource: string;
  description?: string;
}

export interface WidgetMessageTool {
  id: string;
  name: string;
  status: "streaming" | "running" | "completed" | "error";
}

export interface WidgetMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
  hasImage?: boolean;
  tools?: WidgetMessageTool[];
  error?: string;
}

export type MappedSessionUpdate =
  | { type: "activity"; activity: AgentActivity }
  | { type: "text_delta"; delta: string; messageId: string; ordinal: number }
  | { type: "text_ended"; text: string; messageId: string; ordinal: number }
  | { type: "permission"; permission: PendingPermission };
