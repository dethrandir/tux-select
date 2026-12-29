import type {
  AppConfig,
  ConfigPatch,
  ConnectionState,
  DetectedOpenCodeInstall,
} from "@tux-select/core";
import type { TranslationKey } from "@tux-select/core/i18n";
import type { LinuxEnvironment } from "@tux-select/platform-linux";
import type { OpenCodeModelOption } from "../bridge.js";

const MODEL_KEY_SEPARATOR = "\u0000";

export type OnboardingStepId = "opencode" | "handoff" | "wayland";

export interface OpenCodeStatusFeedback {
  tone: "loading" | "success" | "error";
  badge: string;
  hint: string | null;
  detail: string | null;
  canContinue: boolean;
}

export interface SettingsFormState {
  opencodeModelKey: string;
  opencodeAgent: string;
  workspaceDir: string;
  handoffTarget: "auto" | "cli" | "desktop";
  terminalCommand: string;
  shortcut: string;
  freezeOnTrigger: boolean;
  autostart: boolean;
  language: string;
  themeMode: "system" | "dark" | "light";
  glassOpacity: number;
  voiceEnabled: boolean;
  autoListenAfterSelection: boolean;
  voiceBaseUrl: string;
  voiceModel: string;
  voiceLanguage: string;
}

export type TranslatorFn = (
  key: TranslationKey,
  vars?: Record<string, string>,
) => string;

/** Resolves a theme mode (`system` | `dark` | `light`) to a concrete palette. */
export function resolveUiTheme(
  mode: "system" | "dark" | "light",
  prefersLight?: boolean,
): "dark" | "light" {
  if (mode === "light" || mode === "dark") {
    return mode;
  }
  if (prefersLight !== undefined) {
    return prefersLight ? "light" : "dark";
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
  ) {
    return "light";
  }
  return "dark";
}

/** Applies the resolved theme attribute and glass opacity token to the document root. */
export function applyUiTheme(
  mode: "system" | "dark" | "light",
  glassOpacity: number,
): "dark" | "light" {
  const resolved = resolveUiTheme(mode);
  const clampedOpacity = clampGlassOpacity(glassOpacity);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.style.setProperty("--glass-opacity", String(clampedOpacity));
  }
  return resolved;
}

/** Clamps glass opacity to the schema-supported `[0.1, 1]` range. */
export function clampGlassOpacity(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.88;
  }
  return Math.round(Math.min(1, Math.max(0.1, value)) * 100) / 100;
}

/** Encodes a provider/model pair into an unambiguous select option value. */
export function encodeModelOptionKey(providerID: string, id: string): string {
  return `${providerID}${MODEL_KEY_SEPARATOR}${id}`;
}

/** Decodes an option value created by {@link encodeModelOptionKey}. */
export function decodeModelOptionKey(
  key: string,
): { providerID: string; id: string } | null {
  if (!key) {
    return null;
  }
  const sepIndex = key.indexOf(MODEL_KEY_SEPARATOR);
  if (sepIndex <= 0) {
    return null;
  }
  const providerID = key.slice(0, sepIndex).trim();
  const id = key.slice(sepIndex + MODEL_KEY_SEPARATOR.length).trim();
  if (!providerID || !id) {
    return null;
  }
  return { providerID, id };
}

/** Extracts the raw model identifier expected by `AppConfig.opencode.model.id`. */
export function getModelOptionId(option: OpenCodeModelOption): string {
  return option.modelID?.trim() || option.id;
}

export interface SettingsModelOption {
  key: string;
  label: string;
}

/** Keeps the configured model available when OpenCode omits it. */
export function getSettingsModelOptions(
  models: readonly OpenCodeModelOption[],
  selectedKey: string,
): SettingsModelOption[] {
  const labels = new Map<string, string>();
  for (const model of models) {
    const id = getModelOptionId(model);
    const key = encodeModelOptionKey(model.providerID, id);
    if ((model.enabled === false && key !== selectedKey) || labels.has(key)) continue;
    labels.set(key, `${model.name || id} (${model.providerID})`);
  }

  const options = Array.from(labels, ([key, label]) => ({ key, label }));
  if (!labels.has(selectedKey)) {
    const selected = decodeModelOptionKey(selectedKey);
    if (selected) {
      options.unshift({ key: selectedKey, label: `${selected.id} (${selected.providerID})` });
    }
  }
  return options;
}

/** Filters by display name, provider, and raw model ID without changing the configured value. */
export function filterSettingsModelOptions(
  options: readonly SettingsModelOption[],
  search: string,
): readonly SettingsModelOption[] {
  const query = search.trim().toLowerCase();
  if (!query) return options;
  const terms = query.split(/\s+/);
  return options.filter(({ key, label }) => {
    const searchable = `${label} ${key.replace(MODEL_KEY_SEPARATOR, " ")}`.toLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
}

/** Computes the active onboarding steps, skipping irrelevant environment steps. */
export function computeOnboardingSteps(
  detectedInstall: DetectedOpenCodeInstall | null,
  linuxEnv: LinuxEnvironment | null,
): OnboardingStepId[] {
  const steps: OnboardingStepId[] = ["opencode"];
  if (detectedInstall?.needsChoice) {
    steps.push("handoff");
  }
  if (linuxEnv?.sessionType === "wayland") {
    steps.push("wayland");
  }
  return steps;
}

/** Maps a live OpenCode `ConnectionState` into badge copy and actionable recovery hints. */
export function getOpenCodeStatusFeedback(
  state: ConnectionState | null,
  t: TranslatorFn,
): OpenCodeStatusFeedback {
  if (!state) {
    return {
      tone: "loading",
      badge: t("settings.opencode.starting"),
      hint: null,
      detail: null,
      canContinue: false,
    };
  }

  switch (state.status) {
    case "connected":
      return {
        tone: "success",
        badge: t("settings.opencode.connected"),
        hint: t("onboarding.stepOpenCodeReady"),
        detail: state.url,
        canContinue: true,
      };
    case "not_installed":
      return {
        tone: "error",
        badge: t("settings.opencode.notInstalled"),
        hint: t("error.opencodeNotInstalled"),
        detail: state.message || null,
        canContinue: false,
      };
    case "no_auth":
      return {
        tone: "error",
        badge: t("settings.opencode.noAuth"),
        hint: t("error.opencodeNoAuth"),
        detail: state.message || null,
        canContinue: false,
      };
    case "service_error":
      return {
        tone: "error",
        badge: t("settings.opencode.serviceError"),
        hint: t("error.opencodeServiceError"),
        detail: state.message || null,
        canContinue: false,
      };
  }
}

/** Returns true when Wayland users need a compositor keybind hint for `tux-select trigger`. */
export function needsWaylandShortcutHint(
  linuxEnv: LinuxEnvironment | null,
): boolean {
  return (
    linuxEnv?.sessionType === "wayland" &&
    !linuxEnv.portals.globalShortcuts
  );
}

/** Converts a persisted `AppConfig` into editable settings form state. */
export function createSettingsFormState(config: AppConfig): SettingsFormState {
  return {
    opencodeModelKey: config.opencode.model
      ? encodeModelOptionKey(config.opencode.model.providerID, config.opencode.model.id)
      : "",
    opencodeAgent: config.opencode.agent ?? "",
    workspaceDir: config.opencode.workspaceDir,
    handoffTarget: config.opencode.handoffTarget,
    terminalCommand: config.opencode.terminalCommand ?? "",
    shortcut: config.shortcut,
    freezeOnTrigger: config.capture.freezeOnTrigger,
    autostart: config.autostart,
    language: config.language,
    themeMode: config.theme.mode,
    glassOpacity: clampGlassOpacity(config.theme.glassOpacity),
    voiceEnabled: config.voice.enabled,
    autoListenAfterSelection: config.voice.autoListenAfterSelection,
    voiceBaseUrl: config.voice.baseUrl,
    voiceModel: config.voice.model,
    voiceLanguage: config.voice.language ?? "",
  };
}

function modelsEqual(
  a: AppConfig["opencode"]["model"] | undefined,
  b: { providerID: string; id: string } | null,
): boolean {
  if (!a && !b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.providerID === b.providerID && a.id === b.id;
}

/**
 * Builds a `ConfigPatch` from settings form state without ever including STT API keys.
 * Cleared optional fields explicitly emit `null` so `ConfigStore.save()` deletes them.
 */
export function buildSettingsConfigPatch(
  form: SettingsFormState,
  baseline?: AppConfig,
): ConfigPatch {
  const patch: ConfigPatch = {};

  const language = form.language.trim();
  if (language && (!baseline || language !== baseline.language)) {
    patch.language = language;
  }

  const shortcut = form.shortcut.trim();
  if (shortcut && (!baseline || shortcut !== baseline.shortcut)) {
    patch.shortcut = shortcut;
  }

  if (!baseline || form.autostart !== baseline.autostart) {
    patch.autostart = form.autostart;
  }

  const clampedOpacity = clampGlassOpacity(form.glassOpacity);
  const themePatch: NonNullable<ConfigPatch["theme"]> = {};
  if (!baseline || form.themeMode !== baseline.theme.mode) {
    themePatch.mode = form.themeMode;
  }
  if (!baseline || clampedOpacity !== baseline.theme.glassOpacity) {
    themePatch.glassOpacity = clampedOpacity;
  }
  if (Object.keys(themePatch).length > 0) {
    patch.theme = themePatch;
  }

  if (!baseline || form.freezeOnTrigger !== baseline.capture.freezeOnTrigger) {
    patch.capture = { freezeOnTrigger: form.freezeOnTrigger };
  }

  const opencodePatch: NonNullable<ConfigPatch["opencode"]> = {};
  const decodedModel = decodeModelOptionKey(form.opencodeModelKey);
  if (!baseline || !modelsEqual(baseline.opencode.model, decodedModel)) {
    opencodePatch.model = decodedModel
      ? { providerID: decodedModel.providerID, id: decodedModel.id }
      : null;
  }

  const agent = form.opencodeAgent.trim();
  if (!baseline) {
    opencodePatch.agent = agent || null;
  } else if (agent !== (baseline.opencode.agent ?? "")) {
    opencodePatch.agent = agent || null;
  }

  const workspaceDir = form.workspaceDir.trim();
  if (workspaceDir && (!baseline || workspaceDir !== baseline.opencode.workspaceDir)) {
    opencodePatch.workspaceDir = workspaceDir;
  }

  if (!baseline || form.handoffTarget !== baseline.opencode.handoffTarget) {
    opencodePatch.handoffTarget = form.handoffTarget;
  }

  const terminalCommand = form.terminalCommand.trim();
  if (!baseline) {
    opencodePatch.terminalCommand = terminalCommand || null;
  } else if (terminalCommand !== (baseline.opencode.terminalCommand ?? "")) {
    opencodePatch.terminalCommand = terminalCommand || null;
  }

  if (Object.keys(opencodePatch).length > 0) {
    patch.opencode = opencodePatch;
  }

  const voicePatch: NonNullable<ConfigPatch["voice"]> = {};
  if (!baseline || form.voiceEnabled !== baseline.voice.enabled) {
    voicePatch.enabled = form.voiceEnabled;
  }
  if (
    !baseline ||
    form.autoListenAfterSelection !== baseline.voice.autoListenAfterSelection
  ) {
    voicePatch.autoListenAfterSelection = form.autoListenAfterSelection;
  }

  const voiceBaseUrl = form.voiceBaseUrl.trim();
  if (!baseline || voiceBaseUrl !== baseline.voice.baseUrl) {
    voicePatch.baseUrl = voiceBaseUrl;
  }

  const voiceModel = form.voiceModel.trim();
  if (voiceModel && (!baseline || voiceModel !== baseline.voice.model)) {
    voicePatch.model = voiceModel;
  }

  const voiceLanguage = form.voiceLanguage.trim();
  if (!baseline) {
    voicePatch.language = voiceLanguage || null;
  } else if (voiceLanguage !== (baseline.voice.language ?? "")) {
    voicePatch.language = voiceLanguage || null;
  }

  if (Object.keys(voicePatch).length > 0) {
    patch.voice = voicePatch;
  }

  return patch;
}
