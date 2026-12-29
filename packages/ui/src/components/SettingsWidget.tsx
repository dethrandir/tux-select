import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppConfig, ConnectionState } from "@tux-select/core";
import {
  createTranslator,
  getAvailableLocales,
  resolveAppLanguage,
} from "@tux-select/core/i18n";
import {
  getBridge,
  type OpenCodeAgentOption,
  type OpenCodeModelOption,
} from "../bridge.js";
import {
  applyUiTheme,
  buildSettingsConfigPatch,
  clampGlassOpacity,
  createSettingsFormState,
  getOpenCodeStatusFeedback,
  getSettingsModelOptions,
  type SettingsFormState,
} from "../utils/settings-onboarding-logic.js";

type SettingsTabId = "opencode" | "capture" | "appearance" | "voice";

const LOCALE_LABELS: Record<string, string> = {
  en: "English",
  tr: "Türkçe",
};

function createBrowserFallbackConfig(): AppConfig {
  return {
    version: 2,
    language: "auto",
    shortcut: "Alt+Shift+Space",
    autostart: false,
    onboardingCompleted: false,
    theme: {
      mode: "system",
      glassOpacity: 0.88,
    },
    capture: {
      freezeOnTrigger: true,
    },
    opencode: {
      workspaceDir: "~",
      handoffTarget: "auto",
    },
    voice: {
      enabled: false,
      autoListenAfterSelection: false,
      baseUrl: "",
      model: "whisper-1",
    },
  };
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ToggleSwitch({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`ts-switch${checked ? " is-on" : ""}`}
      onClick={() => onToggle(!checked)}
    >
      <span className="ts-switch-thumb" />
    </button>
  );
}

export function SettingsWidget() {
  const bridge = getBridge();

  const [activeTab, setActiveTab] = useState<SettingsTabId>("opencode");
  const [form, setForm] = useState<SettingsFormState>(() =>
    createSettingsFormState(createBrowserFallbackConfig()),
  );
  const baselineRef = useRef<AppConfig | undefined>(undefined);
  const formRef = useRef(form);
  formRef.current = form;

  const [openCodeStatus, setOpenCodeStatus] = useState<ConnectionState | null>(
    null,
  );
  const [models, setModels] = useState<OpenCodeModelOption[]>([]);
  const [modelSearch, setModelSearch] = useState("");
  const [agents, setAgents] = useState<OpenCodeAgentOption[]>([]);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [apiKeyError, setApiKeyError] = useState<string | null>(null);
  const [testState, setTestState] = useState<{
    status: "idle" | "testing" | "ok" | "error";
    message?: string;
  }>({ status: "idle" });
  const [savedVisible, setSavedVisible] = useState(false);

  const debounceTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  const resolvedLocale = useMemo(
    () => resolveAppLanguage(form.language),
    [form.language],
  );
  const systemResolvedLocale = useMemo(() => resolveAppLanguage("auto"), []);
  const t = useMemo(() => createTranslator(resolvedLocale), [resolvedLocale]);
  const availableLocales = useMemo(() => getAvailableLocales(), []);

  const flashSaved = useCallback(() => {
    setSavedVisible(true);
    if (savedTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(savedTimerRef.current);
    }
    if (typeof window !== "undefined") {
      savedTimerRef.current = window.setTimeout(() => {
        setSavedVisible(false);
      }, 1400);
    }
  }, []);

  const persistForm = useCallback(
    async (
      targetForm: SettingsFormState,
      options?: { commitShortcut?: boolean },
    ) => {
      if (!bridge) {
        return;
      }
      const effectiveForm =
        options?.commitShortcut || !baselineRef.current
          ? targetForm
          : { ...targetForm, shortcut: baselineRef.current.shortcut };
      const patch = buildSettingsConfigPatch(effectiveForm, baselineRef.current);
      if (Object.keys(patch).length === 0) {
        return;
      }
      try {
        const updated = await bridge.updateConfig(patch);
        baselineRef.current = updated;
        flashSaved();
      } catch {
        // Keep user edits in local state if validation or IPC rejects.
      }
    },
    [bridge, flashSaved],
  );

  const flushPendingSave = useCallback(async () => {
    if (debounceTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    await persistForm(formRef.current, { commitShortcut: true });
  }, [persistForm]);

  const updateForm = useCallback(
    (
      updater: (prev: SettingsFormState) => SettingsFormState,
      immediate: boolean,
    ) => {
      setForm((prev) => {
        const next = updater(prev);
        formRef.current = next;
        if (immediate) {
          if (debounceTimerRef.current !== null && typeof window !== "undefined") {
            window.clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
          void persistForm(next);
        } else if (typeof window !== "undefined") {
          if (debounceTimerRef.current !== null) {
            window.clearTimeout(debounceTimerRef.current);
          }
          debounceTimerRef.current = window.setTimeout(() => {
            debounceTimerRef.current = null;
            void persistForm(formRef.current);
          }, 240);
        }
        return next;
      });
    },
    [persistForm],
  );

  const refreshOpenCode = useCallback(async () => {
    if (!bridge) {
      return;
    }
    setOpenCodeStatus(null);
    try {
      const status = await bridge.getOpenCodeStatus();
      setOpenCodeStatus(status);
      if (status.status === "connected") {
        const [nextModels, nextAgents] = await Promise.all([
          bridge.listModels().catch(() => []),
          bridge.listAgents().catch(() => []),
        ]);
        setModels(nextModels);
        setAgents(nextAgents);
      } else {
        setModels([]);
        setAgents([]);
      }
    } catch (error) {
      setOpenCodeStatus({
        status: "service_error",
        message: toErrorMessage(error),
      });
    }
  }, [bridge]);

  useEffect(() => {
    applyUiTheme(form.themeMode, form.glassOpacity);
  }, [form.themeMode, form.glassOpacity]);

  useEffect(() => {
    if (!bridge) {
      return;
    }
    let active = true;

    void bridge.getConfig().then((config) => {
      if (!active) {
        return;
      }
      baselineRef.current = config;
      const initial = createSettingsFormState(config);
      formRef.current = initial;
      setForm(initial);
      applyUiTheme(initial.themeMode, initial.glassOpacity);
    });

    void bridge.hasSttApiKey().then((saved) => {
      if (active) {
        setHasApiKey(saved);
      }
    });

    void refreshOpenCode();

    return () => {
      active = false;
      if (debounceTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(debounceTimerRef.current);
      }
      if (savedTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, [bridge, refreshOpenCode]);

  const handleDismiss = useCallback(() => {
    void flushPendingSave().finally(() => {
      bridge?.dismiss();
    });
  }, [bridge, flushPendingSave]);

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

  const handleSaveApiKey = useCallback(async () => {
    const trimmed = apiKeyDraft.trim();
    if (!trimmed || !bridge) {
      return;
    }
    setApiKeyError(null);
    try {
      await bridge.setSttApiKey(trimmed);
      setApiKeyDraft("");
      setHasApiKey(true);
      setTestState({ status: "idle" });
      flashSaved();
    } catch (error) {
      setApiKeyError(toErrorMessage(error));
    }
  }, [apiKeyDraft, bridge, flashSaved]);

  const handleClearApiKey = useCallback(async () => {
    if (!bridge) {
      return;
    }
    setApiKeyError(null);
    try {
      await bridge.setSttApiKey(null);
      setApiKeyDraft("");
      setHasApiKey(false);
      setTestState({ status: "idle" });
      flashSaved();
    } catch (error) {
      setApiKeyError(toErrorMessage(error));
    }
  }, [bridge, flashSaved]);

  const handleTestStt = useCallback(async () => {
    if (!bridge) {
      return;
    }
    setApiKeyError(null);
    setTestState({ status: "testing" });
    try {
      await flushPendingSave();
      if (apiKeyDraft.trim()) {
        await bridge.setSttApiKey(apiKeyDraft.trim());
        setApiKeyDraft("");
        setHasApiKey(true);
      }
      const result = await bridge.testSttConnection();
      if (result.ok) {
        setTestState({ status: "ok", message: t("settings.voice.testOk") });
      } else {
        setTestState({
          status: "error",
          message: result.error || t("error.sttFailed"),
        });
      }
    } catch (error) {
      setTestState({
        status: "error",
        message: toErrorMessage(error),
      });
    }
  }, [apiKeyDraft, bridge, flushPendingSave, t]);

  const statusFeedback = getOpenCodeStatusFeedback(openCodeStatus, t);

  const modelOptions = useMemo(
    () => getSettingsModelOptions(models, form.opencodeModelKey, modelSearch),
    [form.opencodeModelKey, models, modelSearch],
  );

  const selectableAgents = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ id: string; label: string }> = [];
    for (const agent of agents) {
      if ((agent.hidden || agent.mode === "subagent") && agent.id !== form.opencodeAgent) {
        continue;
      }
      if (seen.has(agent.id)) {
        continue;
      }
      seen.add(agent.id);
      list.push({ id: agent.id, label: agent.name || agent.id });
    }
    if (form.opencodeAgent && !seen.has(form.opencodeAgent)) {
      list.unshift({ id: form.opencodeAgent, label: form.opencodeAgent });
    }
    return list;
  }, [agents, form.opencodeAgent]);

  return (
    <div className="ts-panel-shell">
      <section className="ts-glass-card" aria-label={t("settings.title")}>
        <header className="ts-card-header">
          <div className="ts-card-title-row">
            <h1 className="ts-card-title">{t("settings.title")}</h1>
            {savedVisible ? (
              <span className="ts-saved-badge">{t("settings.saved")}</span>
            ) : null}
          </div>
          <div className="ts-card-header-actions">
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

        <nav className="ts-tabs" role="tablist" aria-label={t("settings.title")}>
          {(
            [
              ["opencode", t("settings.tab.opencode")],
              ["capture", t("settings.tab.capture")],
              ["appearance", t("settings.tab.appearance")],
              ["voice", t("settings.tab.voice")],
            ] as const
          ).map(([tabId, label]) => (
            <button
              key={tabId}
              type="button"
              role="tab"
              aria-selected={activeTab === tabId}
              className={`ts-tab-btn${activeTab === tabId ? " is-active" : ""}`}
              onClick={() => {
                void flushPendingSave();
                setActiveTab(tabId);
              }}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="ts-card-body" role="tabpanel">
          {activeTab === "opencode" ? (
            <>
              <div className="ts-field-row">
                <span className="ts-field-label">{t("settings.opencode.status")}</span>
                <div className="ts-card-header-actions">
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
                  <button
                    type="button"
                    className="ts-btn"
                    onClick={() => void refreshOpenCode()}
                    aria-label={t("onboarding.retry")}
                  >
                    {t("onboarding.retry")}
                  </button>
                </div>
              </div>

              {statusFeedback.tone === "error" && statusFeedback.hint ? (
                <div className="ts-inline-hint is-error">
                  <div>{statusFeedback.hint}</div>
                </div>
              ) : null}

              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-oc-model">
                  {t("settings.opencode.model")}
                </label>
                <div className="ts-field-col ts-model-picker">
                  <input
                    type="search"
                    className="ts-input"
                    aria-label={t("settings.opencode.modelSearch")}
                    aria-controls="ts-oc-model"
                    placeholder={t("settings.opencode.modelSearch")}
                    value={modelSearch}
                    onChange={(event) => setModelSearch(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && modelSearch) {
                        event.preventDefault();
                        event.stopPropagation();
                        setModelSearch("");
                      }
                    }}
                  />
                  <select
                    id="ts-oc-model"
                    className="ts-select"
                    value={form.opencodeModelKey}
                    onChange={(event) => {
                      const value = event.target.value;
                      updateForm(
                        (prev) => ({ ...prev, opencodeModelKey: value }),
                        true,
                      );
                      setModelSearch("");
                    }}
                  >
                    <option value="">{t("settings.opencode.modelAuto")}</option>
                    {modelOptions.options.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {modelSearch.trim() && !modelOptions.hasMatches ? (
                    <span className="ts-inline-hint" role="status">
                      {t("settings.opencode.modelNoMatches")}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-oc-agent">
                  {t("settings.opencode.agent")}
                </label>
                <select
                  id="ts-oc-agent"
                  className="ts-select"
                  value={form.opencodeAgent}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateForm(
                      (prev) => ({ ...prev, opencodeAgent: value }),
                      true,
                    );
                  }}
                >
                  <option value="">{t("settings.opencode.agentAuto")}</option>
                  {selectableAgents.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-oc-workspace">
                  {t("settings.opencode.workspaceDir")}
                </label>
                <input
                  id="ts-oc-workspace"
                  type="text"
                  className="ts-input ts-input-mono"
                  value={form.workspaceDir}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateForm(
                      (prev) => ({ ...prev, workspaceDir: value }),
                      false,
                    );
                  }}
                  onBlur={() => void flushPendingSave()}
                />
              </div>

              <div className="ts-field-row">
                <span className="ts-field-label">
                  {t("settings.opencode.handoffTarget")}
                </span>
                <div className="ts-segmented" role="group" aria-label={t("settings.opencode.handoffTarget")}>
                  {(
                    [
                      ["auto", t("settings.opencode.handoffAuto")],
                      ["cli", t("settings.opencode.handoffCli")],
                      ["desktop", t("settings.opencode.handoffDesktop")],
                    ] as const
                  ).map(([target, label]) => (
                    <button
                      key={target}
                      type="button"
                      className={`ts-seg-btn${form.handoffTarget === target ? " is-active" : ""}`}
                      onClick={() => {
                        updateForm(
                          (prev) => ({ ...prev, handoffTarget: target }),
                          true,
                        );
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-oc-terminal">
                  {t("settings.opencode.terminalCommand")}
                </label>
                <input
                  id="ts-oc-terminal"
                  type="text"
                  className="ts-input ts-input-mono"
                  value={form.terminalCommand}
                  placeholder="kitty"
                  onChange={(event) => {
                    const value = event.target.value;
                    updateForm(
                      (prev) => ({ ...prev, terminalCommand: value }),
                      false,
                    );
                  }}
                  onBlur={() => void flushPendingSave()}
                />
              </div>
            </>
          ) : null}

          {activeTab === "capture" ? (
            <>
              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-cap-shortcut">
                  {t("settings.capture.shortcut")}
                </label>
                <input
                  id="ts-cap-shortcut"
                  type="text"
                  className="ts-input ts-input-mono"
                  value={form.shortcut}
                  onChange={(event) => {
                    const value = event.target.value;
                    setForm((prev) => {
                      const next = { ...prev, shortcut: value };
                      formRef.current = next;
                      return next;
                    });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void flushPendingSave();
                    }
                  }}
                  onBlur={() => void flushPendingSave()}
                />
              </div>

              <div className="ts-field-row">
                <span className="ts-field-label">
                  {t("settings.capture.freezeOnTrigger")}
                </span>
                <ToggleSwitch
                  checked={form.freezeOnTrigger}
                  label={t("settings.capture.freezeOnTrigger")}
                  onToggle={(next) => {
                    updateForm(
                      (prev) => ({ ...prev, freezeOnTrigger: next }),
                      true,
                    );
                  }}
                />
              </div>

              <div className="ts-field-row">
                <span className="ts-field-label">
                  {t("settings.capture.autostart")}
                </span>
                <ToggleSwitch
                  checked={form.autostart}
                  label={t("settings.capture.autostart")}
                  onToggle={(next) => {
                    updateForm((prev) => ({ ...prev, autostart: next }), true);
                  }}
                />
              </div>
            </>
          ) : null}

          {activeTab === "appearance" ? (
            <>
              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-app-language">
                  {t("settings.appearance.language")}
                </label>
                <select
                  id="ts-app-language"
                  className="ts-select"
                  value={form.language}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateForm((prev) => ({ ...prev, language: value }), true);
                  }}
                >
                  <option value="auto">
                    {t("settings.appearance.languageAuto", {
                      locale: systemResolvedLocale,
                    })}
                  </option>
                  {availableLocales.map((code) => (
                    <option key={code} value={code}>
                      {LOCALE_LABELS[code] ?? code.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>

              <div className="ts-field-row">
                <span className="ts-field-label">
                  {t("settings.appearance.theme")}
                </span>
                <div className="ts-segmented" role="group" aria-label={t("settings.appearance.theme")}>
                  {(
                    [
                      ["system", t("settings.appearance.themeSystem")],
                      ["dark", t("settings.appearance.themeDark")],
                      ["light", t("settings.appearance.themeLight")],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={`ts-seg-btn${form.themeMode === mode ? " is-active" : ""}`}
                      onClick={() => {
                        updateForm(
                          (prev) => ({ ...prev, themeMode: mode }),
                          true,
                        );
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-app-opacity">
                  {t("settings.appearance.glassOpacity")}
                </label>
                <div className="ts-slider-wrap">
                  <input
                    id="ts-app-opacity"
                    type="range"
                    className="ts-slider"
                    min={0.1}
                    max={1}
                    step={0.02}
                    value={form.glassOpacity}
                    onChange={(event) => {
                      const next = clampGlassOpacity(Number(event.target.value));
                      updateForm(
                        (prev) => ({ ...prev, glassOpacity: next }),
                        false,
                      );
                    }}
                    onMouseUp={() => void flushPendingSave()}
                    onKeyUp={() => void flushPendingSave()}
                  />
                  <span className="ts-slider-val">
                    {Math.round(form.glassOpacity * 100)}%
                  </span>
                </div>
              </div>
            </>
          ) : null}

          {activeTab === "voice" ? (
            <>
              <div className="ts-field-row">
                <span className="ts-field-label">
                  {t("settings.voice.enabled")}
                </span>
                <ToggleSwitch
                  checked={form.voiceEnabled}
                  label={t("settings.voice.enabled")}
                  onToggle={(next) => {
                    updateForm(
                      (prev) => ({ ...prev, voiceEnabled: next }),
                      true,
                    );
                  }}
                />
              </div>

              <div className="ts-field-row">
                <span className="ts-field-label">
                  {t("settings.voice.autoListen")}
                </span>
                <ToggleSwitch
                  checked={form.autoListenAfterSelection}
                  label={t("settings.voice.autoListen")}
                  onToggle={(next) => {
                    updateForm(
                      (prev) => ({ ...prev, autoListenAfterSelection: next }),
                      true,
                    );
                  }}
                />
              </div>

              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-voice-url">
                  {t("settings.voice.baseUrl")}
                </label>
                <input
                  id="ts-voice-url"
                  type="url"
                  className="ts-input ts-input-mono"
                  value={form.voiceBaseUrl}
                  placeholder="https://api.openai.com/v1"
                  onChange={(event) => {
                    const value = event.target.value;
                    updateForm(
                      (prev) => ({ ...prev, voiceBaseUrl: value }),
                      false,
                    );
                  }}
                  onBlur={() => void flushPendingSave()}
                />
              </div>

              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-voice-model">
                  {t("settings.voice.model")}
                </label>
                <input
                  id="ts-voice-model"
                  type="text"
                  className="ts-input ts-input-mono"
                  value={form.voiceModel}
                  placeholder="whisper-1"
                  onChange={(event) => {
                    const value = event.target.value;
                    updateForm(
                      (prev) => ({ ...prev, voiceModel: value }),
                      false,
                    );
                  }}
                  onBlur={() => void flushPendingSave()}
                />
              </div>

              <div className="ts-field-row">
                <label className="ts-field-label" htmlFor="ts-voice-lang">
                  {t("settings.voice.language")}
                </label>
                <input
                  id="ts-voice-lang"
                  type="text"
                  className="ts-input ts-input-mono"
                  value={form.voiceLanguage}
                  placeholder="en"
                  onChange={(event) => {
                    const value = event.target.value;
                    updateForm(
                      (prev) => ({ ...prev, voiceLanguage: value }),
                      false,
                    );
                  }}
                  onBlur={() => void flushPendingSave()}
                />
              </div>

              <div className="ts-field-col">
                <label className="ts-field-label" htmlFor="ts-voice-apikey">
                  {t("settings.voice.apiKey")}
                </label>
                <div className="ts-input-group">
                  <input
                    id="ts-voice-apikey"
                    type="password"
                    className="ts-input ts-input-mono"
                    value={apiKeyDraft}
                    placeholder={
                      hasApiKey ? t("settings.voice.apiKeySaved") : "sk-..."
                    }
                    onChange={(event) => {
                      setApiKeyDraft(event.target.value);
                      if (apiKeyError) {
                        setApiKeyError(null);
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handleSaveApiKey();
                      }
                    }}
                  />
                  {apiKeyDraft.trim() ? (
                    <button
                      type="button"
                      className="ts-btn ts-btn-primary"
                      onClick={() => void handleSaveApiKey()}
                    >
                      {t("settings.voice.apiKeySave")}
                    </button>
                  ) : null}
                  {hasApiKey ? (
                    <button
                      type="button"
                      className="ts-btn"
                      onClick={() => void handleClearApiKey()}
                    >
                      {t("settings.voice.apiKeyClear")}
                    </button>
                  ) : null}
                </div>
                {apiKeyError ? (
                  <div className="ts-inline-hint is-error">{apiKeyError}</div>
                ) : null}
              </div>

              <div className="ts-field-row">
                <button
                  type="button"
                  className="ts-btn"
                  disabled={testState.status === "testing"}
                  onClick={() => void handleTestStt()}
                >
                  {t("settings.voice.test")}
                </button>
                {testState.status === "ok" ? (
                  <span className="ts-status-pill is-success">
                    <span className="ts-status-dot" />
                    {testState.message}
                  </span>
                ) : null}
                {testState.status === "error" ? (
                  <span className="ts-status-pill is-error">
                    <span className="ts-status-dot" />
                    {testState.message}
                  </span>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
