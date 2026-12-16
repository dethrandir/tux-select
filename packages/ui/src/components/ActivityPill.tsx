import type { AgentActivity } from "@tux-select/core";
import type { TranslationKey } from "@tux-select/core/i18n";

export interface ActivityPillProps {
  activity: AgentActivity;
  t: (key: TranslationKey, vars?: Record<string, string>) => string;
}

function formatActivityLabel(
  activity: AgentActivity,
  t: (key: TranslationKey, vars?: Record<string, string>) => string,
): string {
  switch (activity.phase) {
    case "connecting":
      return t("activity.connecting");
    case "thinking":
      return t("activity.thinking");
    case "tool":
      return t("activity.tool", { tool: activity.detail || "tool" });
    case "skill":
      return t("activity.skill", { skill: activity.detail || "skill" });
    case "streaming":
      return t("activity.streaming");
    case "permission":
      return t("activity.permission");
    case "error":
      return activity.detail?.trim() || t("activity.error");
    case "idle":
      return "";
  }
}

export function ActivityPill({ activity, t }: ActivityPillProps) {
  if (activity.phase === "idle") {
    return null;
  }

  const label = formatActivityLabel(activity, t);
  const isError = activity.phase === "error";
  const showDots =
    activity.phase === "connecting" ||
    activity.phase === "thinking" ||
    activity.phase === "tool" ||
    activity.phase === "skill" ||
    activity.phase === "streaming";

  return (
    <div
      className={`ts-activity-pill${isError ? " is-error" : ""}`}
      role="status"
      aria-live="polite"
    >
      {showDots ? (
        <span className="ts-dots" aria-hidden="true">
          <span className="ts-dot" />
          <span className="ts-dot" />
          <span className="ts-dot" />
        </span>
      ) : null}
      <span>{label}</span>
    </div>
  );
}
