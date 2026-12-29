import { describe, expect, it } from "vitest";
import { createDefaultConfig, type AppConfig } from "@tux-select/core";
import { createTranslator } from "@tux-select/core/i18n";
import {
  buildSettingsConfigPatch,
  computeOnboardingSteps,
  createSettingsFormState,
  decodeModelOptionKey,
  encodeModelOptionKey,
  filterSettingsModelOptions,
  getOpenCodeStatusFeedback,
  getSettingsModelOptions,
  needsWaylandShortcutHint,
} from "../../utils/settings-onboarding-logic.js";

describe("settings model search", () => {
  const claudeKey = encodeModelOptionKey("anthropic", "claude-sonnet-4-5");
  const gptKey = encodeModelOptionKey("openai", "gpt-5.2");
  const models = [
    { id: "display-id", modelID: "claude-sonnet-4-5", providerID: "anthropic", name: "Claude Sonnet" },
    { id: "gpt-5.2", providerID: "openai", name: "GPT 5.2" },
  ];

  it("matches names, raw IDs, and providers without including unrelated selections", () => {
    const options = getSettingsModelOptions(models, gptKey);
    for (const search of ["  SONNET  ", "claude-sonnet-4-5", "anthropic sonnet"]) {
      expect(filterSettingsModelOptions(options, search).map(({ key }) => key))
        .toEqual([claudeKey]);
    }
    expect(filterSettingsModelOptions(options, "OpenAI").map(({ key }) => key))
      .toEqual([gptKey]);
  });

  it("reports no matches while retaining a configured model missing from the list", () => {
    const options = getSettingsModelOptions(models.slice(1), claudeKey);
    expect(filterSettingsModelOptions(options, "no match")).toEqual([]);
    expect(options.find(({ key }) => key === claudeKey)?.label).toBe("claude-sonnet-4-5 (anthropic)");
  });
});

describe("onboarding step logic", () => {
  it("includes all 3 steps when OpenCode choice is needed and session is Wayland", () => {
    const steps = computeOnboardingSteps(
      {
        cliPath: "/usr/bin/opencode",
        desktopCommand: "opencode-desktop",
        terminalCommand: "kitty",
        needsChoice: true,
      },
      {
        sessionType: "wayland",
        desktop: "kde",
        portals: {
          globalShortcuts: true,
          screenCast: true,
          screenshot: true,
        },
      },
    );

    expect(steps).toEqual(["opencode", "handoff", "wayland"]);
  });

  it("skips handoff step when only one OpenCode binary is installed", () => {
    const steps = computeOnboardingSteps(
      {
        cliPath: "/usr/bin/opencode",
        desktopCommand: null,
        terminalCommand: "kitty",
        needsChoice: false,
      },
      {
        sessionType: "wayland",
        desktop: "gnome",
        portals: {
          globalShortcuts: false,
          screenCast: true,
          screenshot: true,
        },
      },
    );

    expect(steps).toEqual(["opencode", "wayland"]);
  });

  it("skips Wayland portal step on X11", () => {
    const steps = computeOnboardingSteps(
      {
        cliPath: "/usr/bin/opencode",
        desktopCommand: "opencode-desktop",
        terminalCommand: "alacritty",
        needsChoice: true,
      },
      {
        sessionType: "x11",
        desktop: "xfce",
        portals: {
          globalShortcuts: false,
          screenCast: false,
          screenshot: false,
        },
      },
    );

    expect(steps).toEqual(["opencode", "handoff"]);
  });

  it("surfaces actionable recovery hints for not_installed, no_auth, and service_error", () => {
    const t = createTranslator("en");

    const connected = getOpenCodeStatusFeedback(
      { status: "connected", url: "http://127.0.0.1:4096" },
      t,
    );
    expect(connected.tone).toBe("success");
    expect(connected.canContinue).toBe(true);

    const notInstalled = getOpenCodeStatusFeedback(
      { status: "not_installed", message: "ENOENT opencode" },
      t,
    );
    expect(notInstalled.tone).toBe("error");
    expect(notInstalled.canContinue).toBe(false);
    expect(notInstalled.hint).toBe(t("error.opencodeNotInstalled"));

    const noAuth = getOpenCodeStatusFeedback(
      { status: "no_auth", message: "No active credentials" },
      t,
    );
    expect(noAuth.tone).toBe("error");
    expect(noAuth.canContinue).toBe(false);
    expect(noAuth.hint).toBe(t("error.opencodeNoAuth"));

    const serviceError = getOpenCodeStatusFeedback(
      { status: "service_error", message: "Connection refused" },
      t,
    );
    expect(serviceError.tone).toBe("error");
    expect(serviceError.canContinue).toBe(false);
    expect(serviceError.hint).toBe(t("error.opencodeServiceError"));
    expect(serviceError.detail).toBe("Connection refused");
  });

  it("flags Wayland shortcut portal hint only when on Wayland without GlobalShortcuts portal", () => {
    expect(
      needsWaylandShortcutHint({
        sessionType: "wayland",
        desktop: "sway",
        portals: {
          globalShortcuts: false,
          screenCast: true,
          screenshot: true,
        },
      }),
    ).toBe(true);

    expect(
      needsWaylandShortcutHint({
        sessionType: "wayland",
        desktop: "kde",
        portals: {
          globalShortcuts: true,
          screenCast: true,
          screenshot: true,
        },
      }),
    ).toBe(false);

    expect(
      needsWaylandShortcutHint({
        sessionType: "x11",
        desktop: "other",
        portals: {
          globalShortcuts: false,
          screenCast: false,
          screenshot: false,
        },
      }),
    ).toBe(false);
  });
});

describe("settings form and config patch generation", () => {
  it("never includes apiKey in ConfigPatch and builds clean diffs", () => {
    const baseline = createDefaultConfig("/home/tester");
    const form = createSettingsFormState(baseline);

    const updated = {
      ...form,
      language: "tr",
      shortcut: "Ctrl+Alt+Space",
      autostart: false,
      freezeOnTrigger: false,
      themeMode: "light" as const,
      glassOpacity: 0.9,
      workspaceDir: "/home/tester/projects",
      handoffTarget: "desktop" as const,
      voiceEnabled: true,
      autoListenAfterSelection: true,
      voiceBaseUrl: "https://api.openai.com/v1",
      voiceModel: "gpt-4o-mini-transcribe",
      apiKey: "sk-secret-must-never-leak",
    };

    const patch = buildSettingsConfigPatch(updated, baseline);
    const serialized = JSON.stringify(patch);

    expect(serialized).not.toContain("sk-secret-must-never-leak");
    expect(serialized).not.toContain("apiKey");
    expect(patch).toEqual({
      language: "tr",
      shortcut: "Ctrl+Alt+Space",
      autostart: false,
      theme: {
        mode: "light",
        glassOpacity: 0.9,
      },
      capture: {
        freezeOnTrigger: false,
      },
      opencode: {
        workspaceDir: "/home/tester/projects",
        handoffTarget: "desktop",
      },
      voice: {
        enabled: true,
        autoListenAfterSelection: true,
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini-transcribe",
      },
    });
  });

  it("emits null for cleared optional fields (model, agent, terminalCommand, voice.language)", () => {
    const baseline: AppConfig = {
      ...createDefaultConfig("/home/tester"),
      opencode: {
        model: { providerID: "anthropic", id: "claude-sonnet-4" },
        agent: "build",
        workspaceDir: "/home/tester",
        handoffTarget: "cli",
        terminalCommand: "kitty",
      },
      voice: {
        enabled: true,
        autoListenAfterSelection: false,
        baseUrl: "https://api.openai.com/v1",
        model: "whisper-1",
        language: "tr",
      },
    };

    const form = createSettingsFormState(baseline);
    expect(form.opencodeModelKey).toBe(
      encodeModelOptionKey("anthropic", "claude-sonnet-4"),
    );

    const cleared = {
      ...form,
      opencodeModelKey: "",
      opencodeAgent: "",
      terminalCommand: "   ",
      voiceLanguage: "",
    };

    const patch = buildSettingsConfigPatch(cleared, baseline);
    expect(patch).toEqual({
      opencode: {
        model: null,
        agent: null,
        terminalCommand: null,
      },
      voice: {
        language: null,
      },
    });
  });

  it("encodes and decodes model keys cleanly including slashes in model IDs", () => {
    const key = encodeModelOptionKey("openrouter", "anthropic/claude-3.5-sonnet");
    expect(decodeModelOptionKey(key)).toEqual({
      providerID: "openrouter",
      id: "anthropic/claude-3.5-sonnet",
    });
    expect(decodeModelOptionKey("")).toBeNull();
  });

  it("clamps glassOpacity and skips empty required strings", () => {
    const baseline = createDefaultConfig("/home/tester");
    const form = {
      ...createSettingsFormState(baseline),
      glassOpacity: 0.02,
      shortcut: "   ",
      workspaceDir: "",
      voiceModel: " ",
    };

    const patch = buildSettingsConfigPatch(form, baseline);
    expect(patch.theme?.glassOpacity).toBe(0.1);
    expect(patch.shortcut).toBeUndefined();
    expect(patch.opencode?.workspaceDir).toBeUndefined();
    expect(patch.voice?.model).toBeUndefined();
  });
});
