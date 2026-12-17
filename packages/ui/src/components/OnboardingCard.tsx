import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ConnectionState,
  DetectedOpenCodeInstall,
} from "@tux-select/core";
import { createTranslator, resolveAppLanguage } from "@tux-select/core/i18n";
import type { LinuxEnvironment } from "@tux-select/platform-linux";
import { getBridge } from "../bridge.js";
import {
  applyUiTheme,
  computeOnboardingSteps,
  getOpenCodeStatusFeedback,
  needsWaylandShortcutHint,
} from "../utils/settings-onboarding-logic.js";

export function OnboardingCard() {
  const bridge = getBridge();

  const [language, setLanguage] = useState(() => resolveAppLanguage("auto"));
  const [openCodeStatus, setOpenCodeStatus] = useState<ConnectionState | null>(
    null,
  );
  const [detectedInstall, setDetectedInstall] =
    useState<DetectedOpenCodeInstall | null>(null);
  const [linuxEnv, setLinuxEnv] = useState<LinuxEnvironment | null>(null);
  const [handoffChoice, setHandoffChoice] = useState<"cli" | "desktop">("cli");
  const [stepIndex, setStepIndex] = useState(0);

  const [waylandState, setWaylandState] = useState<{
    status: "idle" | "requesting" | "granted" | "error";
    error?: string;
  }>({ status: "idle" });
  const [completing, setCompleting] = useState(false);

  const t = useMemo(() => createTranslator(language), [language]);

  const steps = useMemo(
    () => computeOnboardingSteps(detectedInstall, linuxEnv),
    [detectedInstall, linuxEnv],
  );
  const safeStepIndex = Math.min(stepIndex, Math.max(0, steps.length - 1));
  const currentStep = steps[safeStepIndex] ?? "opencode";
  const isLastStep = safeStepIndex >= steps.length - 1;

  const refreshOpenCode = useCallback(async () => {
    if (!bridge) {
      return;
    }
    setOpenCodeStatus(null);
    try {
      const status = await bridge.getOpenCodeStatus();
      setOpenCodeStatus(status);
    } catch (error) {
      setOpenCodeStatus({
        status: "service_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [bridge]);

  useEffect(() => {
    applyUiTheme("system", 0.88);
    if (!bridge) {
      return;
    }

    let active = true;
    void bridge.getConfig().then((config) => {
      if (!active) {
        return;
      }
      setLanguage(resolveAppLanguage(config.language));
      applyUiTheme(config.theme.mode, config.theme.glassOpacity);
      if (config.opencode.handoffTarget === "desktop") {
        setHandoffChoice("desktop");
      } else {
        setHandoffChoice("cli");
      }
    });

    void bridge.getDetectedInstall().then((install) => {
      if (active) {
        setDetectedInstall(install);
      }
    });

    void bridge.getLinuxEnv().then((env) => {
      if (active) {
        setLinuxEnv(env);
      }
    });

    void refreshOpenCode();

    return () => {
      active = false;
    };
  }, [bridge, refreshOpenCode]);

  const handleDismiss = useCallback(() => {
    bridge?.dismiss();
  }, [bridge]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleDismiss();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleDismiss]);

  const handleSelectHandoff = useCallback(
    async (target: "cli" | "desktop") => {
      setHandoffChoice(target);
      await bridge?.updateConfig({ opencode: { handoffTarget: target } });
    },
    [bridge],
  );

  const handleGrantWayland = useCallback(async () => {
    if (!bridge) {
      return;
    }
    setWaylandState({ status: "requesting" });
    try {
      const result = await bridge.requestWaylandCapturePermission();
      if (result.ok) {
        setWaylandState({ status: "granted" });
      } else {
        setWaylandState({
          status: "error",
          error: result.error || t("error.captureFailed"),
        });
      }
    } catch (error) {
      setWaylandState({
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, [bridge, t]);

  const handleFinish = useCallback(async () => {
    if (completing) {
      return;
    }
    setCompleting(true);
    try {
      if (currentStep === "handoff") {
        await bridge?.updateConfig({ opencode: { handoffTarget: handoffChoice } });
      }
      await bridge?.completeOnboarding();
      bridge?.dismiss();
    } finally {
      setCompleting(false);
    }
  }, [bridge, completing, currentStep, handoffChoice]);

  const handleNext = useCallback(async () => {
    if (currentStep === "handoff") {
      await bridge?.updateConfig({ opencode: { handoffTarget: handoffChoice } });
    }
    if (isLastStep) {
      await handleFinish();
      return;
    }
    setStepIndex((idx) => Math.min(steps.length - 1, idx + 1));
  }, [bridge, currentStep, handoffChoice, handleFinish, isLastStep, steps.length]);

  const statusFeedback = getOpenCodeStatusFeedback(openCodeStatus, t);
  const showShortcutHint = needsWaylandShortcutHint(linuxEnv);

  return (
    <div className="ts-panel-shell">
      <section
        className="ts-glass-card ts-onboarding-card"
        aria-label={t("onboarding.title")}
      >
        <header className="ts-card-header">
          <div className="ts-card-title-row">
            <h1 className="ts-card-title">{t("onboarding.title")}</h1>
          </div>
          <div className="ts-card-header-actions">
            {steps.length > 1 ? (
              <div className="ts-step-dots" aria-hidden="true">
                {steps.map((step, idx) => (
                  <span
                    key={step}
                    className={`ts-step-dot${
                      idx === safeStepIndex
                        ? " is-active"
                        : idx < safeStepIndex
                          ? " is-done"
                          : ""
                    }`}
                  />
                ))}
              </div>
            ) : null}
            <button
              type="button"
              className="ts-icon-btn"
              onClick={handleDismiss}
              title={t("widget.close")}
              aria-label={t("widget.close")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>
        </header>

        <div className="ts-card-body">
          {currentStep === "opencode" ? (
            <>
              <div className="ts-field-row">
                <h2 className="ts-step-heading">{t("onboarding.stepOpenCode")}</h2>
                <span
                  className={`ts-status-pill${
                    statusFeedback.tone === "success"
                      ? " is-success"
                      : statusFeedback.tone === "error"
                        ? " is-error"
                        : ""
                  }`}
                >
                  <span className="ts-status-dot" />
                  {statusFeedback.badge}
                </span>
              </div>

              {statusFeedback.hint ? (
                <div
                  className={`ts-inline-hint${
                    statusFeedback.tone === "error" ? " is-error" : ""
                  }`}
                >
                  <div>{statusFeedback.hint}</div>
                  {statusFeedback.detail ? (
                    <div className="ts-inline-detail">{statusFeedback.detail}</div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}

          {currentStep === "handoff" ? (
            <>
              <h2 className="ts-step-heading">{t("onboarding.stepHandoff")}</h2>
              <div className="ts-choice-grid" role="radiogroup" aria-label={t("onboarding.stepHandoff")}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={handoffChoice === "cli"}
                  className={`ts-choice-card${handoffChoice === "cli" ? " is-selected" : ""}`}
                  onClick={() => void handleSelectHandoff("cli")}
                >
                  <span className="ts-choice-title">
                    {t("settings.opencode.handoffCli")}
                  </span>
                  {detectedInstall?.terminalCommand ? (
                    <span className="ts-choice-meta">
                      {detectedInstall.terminalCommand}
                    </span>
                  ) : null}
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={handoffChoice === "desktop"}
                  className={`ts-choice-card${handoffChoice === "desktop" ? " is-selected" : ""}`}
                  onClick={() => void handleSelectHandoff("desktop")}
                >
                  <span className="ts-choice-title">
                    {t("settings.opencode.handoffDesktop")}
                  </span>
                  {detectedInstall?.desktopCommand ? (
                    <span className="ts-choice-meta">
                      {detectedInstall.desktopCommand}
                    </span>
                  ) : null}
                </button>
              </div>
            </>
          ) : null}

          {currentStep === "wayland" ? (
            <>
              <div className="ts-field-row">
                <h2 className="ts-step-heading">{t("onboarding.stepWayland")}</h2>
                {waylandState.status === "granted" ? (
                  <span className="ts-status-pill is-success">
                    <span className="ts-status-dot" />
                    {t("onboarding.stepWaylandGranted")}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="ts-btn ts-btn-primary"
                    disabled={waylandState.status === "requesting"}
                    onClick={() => void handleGrantWayland()}
                  >
                    {t("onboarding.stepWaylandAction")}
                  </button>
                )}
              </div>

              {waylandState.status === "error" && waylandState.error ? (
                <div className="ts-inline-hint is-error">{waylandState.error}</div>
              ) : null}

              {showShortcutHint ? (
                <div className="ts-inline-hint">
                  <span className="ts-input-mono">
                    {t("onboarding.waylandShortcutHint")}
                  </span>
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <footer className="ts-card-footer">
          {safeStepIndex > 0 ? (
            <button
              type="button"
              className="ts-btn"
              onClick={() => setStepIndex((idx) => Math.max(0, idx - 1))}
            >
              {t("onboarding.back")}
            </button>
          ) : null}

          {currentStep === "opencode" ? (
            <button
              type="button"
              className={`ts-btn${!statusFeedback.canContinue ? " ts-btn-primary" : ""}`}
              onClick={() => void refreshOpenCode()}
            >
              {t("onboarding.retry")}
            </button>
          ) : null}

          <button
            type="button"
            className="ts-btn ts-btn-primary"
            disabled={
              completing ||
              (currentStep === "opencode" && !statusFeedback.canContinue)
            }
            onClick={() => void handleNext()}
          >
            {isLastStep ? t("onboarding.finish") : t("onboarding.continue")}
          </button>
        </footer>
      </section>
    </div>
  );
}
