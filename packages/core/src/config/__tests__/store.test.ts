import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigStore } from "../store.js";

describe("ConfigStore", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "tux-select-config-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("loads defaults when config file does not exist", async () => {
    const xdgHome = join(tempDir, "xdg");
    const homeDir = join(tempDir, "home");
    const store = new ConfigStore({
      homeDir,
      env: { XDG_CONFIG_HOME: xdgHome, HOME: homeDir },
    });

    expect(store.getPath()).toBe(join(xdgHome, "tux-select", "config.json"));

    const config = await store.load();
    expect(config.version).toBe(2);
    expect(config.language).toBe("auto");
    expect(config.shortcut).toBe("Alt+Shift+Space");
    expect(config.autostart).toBe(false);
    expect(config.onboardingCompleted).toBe(false);
    expect(config.theme.mode).toBe("system");
    expect(config.theme.glassOpacity).toBeGreaterThan(0);
    expect(config.theme.glassOpacity).toBeLessThanOrEqual(1);
    expect(config.capture.freezeOnTrigger).toBe(true);
    expect(config.opencode.workspaceDir).toBe(homeDir);
    expect(config.opencode.handoffTarget).toBe("auto");
    expect(config.voice.enabled).toBe(false);
    expect(config.voice.autoListenAfterSelection).toBe(false);
  });

  it("falls back to ~/.config when XDG_CONFIG_HOME is unset", () => {
    const homeDir = join(tempDir, "home");
    const store = new ConfigStore({
      homeDir,
      env: { HOME: homeDir },
    });

    expect(store.getPath()).toBe(
      join(homeDir, ".config", "tux-select", "config.json"),
    );
  });

  it("saves partial updates atomically and preserves untouched fields", async () => {
    const configPath = join(tempDir, "nested", "config.json");
    const homeDir = join(tempDir, "home");
    const store = new ConfigStore({ configPath, homeDir });

    const first = await store.save({
      language: "tr",
      theme: { mode: "dark" },
      opencode: {
        handoffTarget: "cli",
        model: { providerID: "openai", id: "gpt-4.1" },
      },
    });

    expect(first.language).toBe("tr");
    expect(first.theme.mode).toBe("dark");
    expect(first.capture.freezeOnTrigger).toBe(true);
    expect(first.opencode.handoffTarget).toBe("cli");
    expect(first.opencode.workspaceDir).toBe(homeDir);

    const second = await store.save({
      voice: { enabled: true, baseUrl: "http://127.0.0.1:8080/v1" },
    });

    expect(second.language).toBe("tr");
    expect(second.theme.mode).toBe("dark");
    expect(second.opencode.handoffTarget).toBe("cli");
    expect(second.opencode.model).toEqual({
      providerID: "openai",
      id: "gpt-4.1",
    });
    expect(second.voice.enabled).toBe(true);
    expect(second.voice.baseUrl).toBe("http://127.0.0.1:8080/v1");
    expect(second.voice.autoListenAfterSelection).toBe(false);

    const fileStat = await stat(configPath);
    expect(fileStat.mode & 0o777).toBe(0o600);

    const persisted = JSON.parse(await readFile(configPath, "utf8"));
    expect(persisted.language).toBe("tr");
    expect(persisted.voice.enabled).toBe(true);
  });

  it("recovers cleanly to defaults when config JSON is corrupted", async () => {
    const configPath = join(tempDir, "tux-select", "config.json");
    const homeDir = join(tempDir, "home");
    await mkdir(join(tempDir, "tux-select"), { recursive: true });
    await writeFile(configPath, "{ invalid json :::", "utf8");

    const store = new ConfigStore({ configPath, homeDir });
    const recovered = await store.load();

    expect(recovered.version).toBe(2);
    expect(recovered.capture.freezeOnTrigger).toBe(true);
    expect(recovered.opencode.workspaceDir).toBe(homeDir);

    const backupRaw = await readFile(`${configPath}.corrupt`, "utf8");
    expect(backupRaw).toBe("{ invalid json :::");
  });

  it("never persists unknown raw voice apiKey fields in config.json", async () => {
    const configPath = join(tempDir, "config.json");
    const store = new ConfigStore({ configPath, homeDir: tempDir });

    const unsafePatch = {
      voice: { enabled: true, apiKey: "sk-should-not-be-saved" },
    } as unknown as Parameters<ConfigStore["save"]>[0];

    await store.save(unsafePatch);
    const raw = await readFile(configPath, "utf8");
    expect(raw).not.toContain("sk-should-not-be-saved");
  });

  it("serializes concurrent saves without losing partial updates", async () => {
    const configPath = join(tempDir, "config.json");
    const store = new ConfigStore({ configPath, homeDir: tempDir });

    await Promise.all([
      store.save({ language: "tr" }),
      store.save({ capture: { freezeOnTrigger: false } }),
      store.save({ onboardingCompleted: true }),
    ]);

    const finalConfig = await store.load();
    expect(finalConfig.language).toBe("tr");
    expect(finalConfig.capture.freezeOnTrigger).toBe(false);
    expect(finalConfig.onboardingCompleted).toBe(true);
  });

  it("clears optional fields when null is passed while leaving undefined fields intact", async () => {
    const configPath = join(tempDir, "config.json");
    const store = new ConfigStore({ configPath, homeDir: tempDir });

    await store.save({
      capture: { freezeOnTrigger: false, restoreToken: "tok-123" },
      opencode: {
        model: { providerID: "anthropic", id: "claude-sonnet-4" },
        agent: "build",
        terminalCommand: "kitty",
        handoffTarget: "cli",
      },
      voice: { enabled: true, language: "tr" },
    });

    const cleared = await store.save({
      capture: { restoreToken: null },
      opencode: {
        model: null,
        agent: null,
        terminalCommand: null,
      },
      voice: { language: null },
    });

    expect(cleared.capture.restoreToken).toBeUndefined();
    expect(cleared.capture.freezeOnTrigger).toBe(false);
    expect(cleared.opencode.model).toBeUndefined();
    expect(cleared.opencode.agent).toBeUndefined();
    expect(cleared.opencode.terminalCommand).toBeUndefined();
    expect(cleared.opencode.handoffTarget).toBe("cli");
    expect(cleared.voice.language).toBeUndefined();
    expect(cleared.voice.enabled).toBe(true);

    const reloaded = await store.load();
    expect(reloaded.capture.restoreToken).toBeUndefined();
    expect(reloaded.capture.freezeOnTrigger).toBe(false);
    expect(reloaded.opencode.model).toBeUndefined();
    expect(reloaded.opencode.agent).toBeUndefined();
    expect(reloaded.opencode.terminalCommand).toBeUndefined();
    expect(reloaded.opencode.handoffTarget).toBe("cli");
    expect(reloaded.voice.language).toBeUndefined();
    expect(reloaded.voice.enabled).toBe(true);
  });
});
