import { describe, expect, it } from "vitest";
import { createDefaultConfig, type ConnectionState } from "@tux-select/core";
import type { LinuxEnvironment } from "@tux-select/platform-linux";
import {
  collectDoctorReport,
  formatDoctorReport,
  type DoctorDeps,
} from "../doctor.js";

function createDoctorDeps(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  const defaultEnv: LinuxEnvironment = {
    sessionType: "wayland",
    desktop: "kde",
    portals: {
      globalShortcuts: true,
      screenCast: true,
      screenshot: true,
    },
  };
  const defaultConfig = createDefaultConfig("/home/testuser");

  return {
    detectEnvironment: async () => defaultEnv,
    ensureConnected: async (): Promise<ConnectionState> => ({
      status: "connected",
      url: "http://127.0.0.1:4096",
    }),
    detectInstall: async () => ({
      cliPath: "/home/testuser/.opencode/bin/opencode",
      desktopCommand: "/usr/bin/opencode-desktop",
      terminalCommand: "/usr/bin/konsole",
      needsChoice: true,
    }),
    loadConfig: async () => ({
      configPath: "/home/testuser/.config/tux-select/config.json",
      config: defaultConfig,
    }),
    desktopEntryPath: "/home/testuser/.local/share/applications/dev.dethrandir.TuxSelect.desktop",
    socketPath: "/run/user/1000/tux-select.sock",
    daemonLogPath: "/home/testuser/.local/state/tux-select/daemon.log",
    pingDaemon: async () => true,
    detectSandboxStatus: async () => ({
      usernsRestricted: false,
      suidSandboxReady: false,
      appArmorProfilePresent: false,
      needsNoSandboxFallback: false,
    }),
    fileExists: async () => true,
    isAutostartEnabled: async () => false,
    hasSttApiKey: async () => false,
    cliPath: "/usr/local/bin/tux-select",
    ...overrides,
  };
}

describe("doctor", () => {
  it("formats connected KDE Wayland environment with portals, desktop entry, and CLI/Desktop detection", async () => {
    const report = await collectDoctorReport(createDoctorDeps());
    const output = formatDoctorReport(report);

    expect(output).toContain("Session: wayland");
    expect(output).toContain("Desktop: kde");
    expect(output).toContain("Status: running (/run/user/1000/tux-select.sock)");
    expect(output).toContain("AppArmor userns: unrestricted");
    expect(output).toContain("GlobalShortcuts: available");
    expect(output).toContain("ScreenCast: available");
    expect(output).toContain("Screenshot: available");
    expect(output).toContain("dev.dethrandir.TuxSelect.desktop");
    expect(output).toContain("installed");
    expect(output).toContain("OpenCode service: connected (http://127.0.0.1:4096)");
    expect(output).toContain("OpenCode CLI: /home/testuser/.opencode/bin/opencode");
    expect(output).toContain("OpenCode Desktop: /usr/bin/opencode-desktop");
    expect(output).toContain("Terminal: /usr/bin/konsole");
  });

  it("reports not_installed, no_auth, missing portals fallback hint, and missing desktop entry clearly", async () => {
    const notInstalledReport = await collectDoctorReport(
      createDoctorDeps({
        detectEnvironment: async () => ({
          sessionType: "wayland",
          desktop: "sway",
          portals: {
            globalShortcuts: false,
            screenCast: true,
            screenshot: false,
          },
        }),
        ensureConnected: async () => ({
          status: "not_installed",
          message: "opencode binary not found",
        }),
        detectInstall: async () => ({
          cliPath: null,
          desktopCommand: null,
          terminalCommand: "/usr/bin/foot",
          needsChoice: false,
        }),
        fileExists: async () => false,
      }),
    );

    const notInstalledText = formatDoctorReport(notInstalledReport);
    expect(notInstalledText).toContain("Session: wayland");
    expect(notInstalledText).toContain("Desktop: sway");
    expect(notInstalledText).toContain("GlobalShortcuts: unavailable");
    expect(notInstalledText).toContain("tux-select trigger");
    expect(notInstalledText).toContain("missing");
    expect(notInstalledText).toContain("OpenCode service: not_installed");
    expect(notInstalledText).toContain("OpenCode CLI: not found");
    expect(notInstalledText).toContain("OpenCode Desktop: not found");

    const noAuthReport = await collectDoctorReport(
      createDoctorDeps({
        ensureConnected: async () => ({
          status: "no_auth",
          message: "No active OpenCode providers or credentials configured.",
        }),
      }),
    );

    const noAuthText = formatDoctorReport(noAuthReport);
    expect(noAuthText).toContain("OpenCode service: no_auth");
    expect(noAuthText).toContain("opencode auth login");
  });

  it("reports stopped daemon and Ubuntu AppArmor --no-sandbox fallback status", async () => {
    const report = await collectDoctorReport(
      createDoctorDeps({
        pingDaemon: async () => false,
        detectSandboxStatus: async () => ({
          usernsRestricted: true,
          suidSandboxReady: false,
          appArmorProfilePresent: false,
          needsNoSandboxFallback: true,
        }),
      }),
    );

    const output = formatDoctorReport(report);
    expect(output).toContain("Status: stopped (/run/user/1000/tux-select.sock)");
    expect(output).toContain(
      "AppArmor userns: restricted (auto --no-sandbox fallback active)",
    );
  });
});
