import { useState } from "react";
import type { PendingPermission } from "@tux-select/core";
import type { TranslationKey } from "@tux-select/core/i18n";

export interface PermissionPillProps {
  permission: PendingPermission;
  t: (key: TranslationKey, vars?: Record<string, string>) => string;
  onReply: (permissionId: string, decision: "allow" | "deny") => Promise<void> | void;
}

export function PermissionPill({
  permission,
  t,
  onReply,
}: PermissionPillProps) {
  const [submitting, setSubmitting] = useState(false);

  const handleDecision = async (decision: "allow" | "deny") => {
    if (submitting) {
      return;
    }
    setSubmitting(true);
    try {
      await onReply(permission.id, decision);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ts-permission-pill" role="alertdialog" aria-label={permission.action}>
      <div className="ts-permission-info">
        <span className="ts-permission-title">
          {permission.description || permission.action}
        </span>
        <span className="ts-permission-resource" title={permission.resource}>
          {permission.action}: {permission.resource}
        </span>
      </div>
      <div className="ts-permission-actions">
        <button
          type="button"
          className="ts-perm-btn ts-perm-deny"
          disabled={submitting}
          onClick={() => void handleDecision("deny")}
        >
          {t("permission.deny")}
        </button>
        <button
          type="button"
          className="ts-perm-btn ts-perm-allow"
          disabled={submitting}
          onClick={() => void handleDecision("allow")}
        >
          {t("permission.allow")}
        </button>
      </div>
    </div>
  );
}
