import { describe, expect, it, vi } from "vitest";
import {
  createDefaultConfig,
  detectOpenCodeInstall,
  getDefaultShortcut,
  launchHandoff,
  resolveConfigPath,
  resolveHandoffPlan,
} from "@tux-select/core";
import {
  detectLinuxEnvironment,
  ensureDesktopEntry,
  getSocketPath,
  isAutostartEnabled,
  setAutostart,
} from "@tux-select/platform-linux";
import { formatDoctorReport } from "../doctor.js";
import { detectLinuxSandboxStatus, resolveDaemonLogPath } from "../sandbox.js";
import { createSecretStore } from "../secret-store.js";
import { createShortcutManager } from "../shortcuts.js";

describe("Windows cross-platform support", () => {
  it("resolves Windows default shortcut, APPDATA config path, and LOCALAPPDATA log path", () => {
    expect(getDefaultShortcut("linux")).toBe("Super+X");
    expect(getDefaultShortcut("win32")).toBe("Alt+X");

    const winDefaults = createDefaultConfig("C:\\Users\\efe", "win32");
    expect(winDefaults.shortcut).toBe("Alt+X");

    expect(
      resolveConfigPath({
        platform: "win32",
        env: { APPDATA: "C:\\Users\\efe\\AppData\\Roaming" },
      }),
    ).toBe("C:\\Users\\efe\\AppData\\Roaming\\tux-select\\config.json");

    expect(
      resolveDaemonLogPath(
        { LOCALAPPDATA: "C:\\Users\\efe\\AppData\\Local" },
        "C:\\Users\\efe",
        "win32",
      ),
    ).toBe("C:\\Users\\efe\\AppData\\Local\\tux-select\\daemon.log");
  });

  it("detects Windows environment, Named Pipe IPC path, and skips Linux sandbox checks", async () => {
    const env = await detectLinuxEnvironment({}, undefined, "win32");
    expect(env).toEqual({
      sessionType: "windows",
      desktop: "windows",
      portals: {
        globalShortcuts: false,
        screenCast: false,
        screenshot: false,
      },
    });

    expect(getSocketPath({ USERNAME: "Efe Ozturk" }, "win32")).toBe(
      "\\\\.\\pipe\\tux-select-Efe_Ozturk",
    );

    const sandbox = await detectLinuxSandboxStatus(
      "C:\\electron\\electron.exe",
      { platform: "win32" },
    );
    expect(sandbox.needsNoSandboxFallback).toBe(false);
    expect(sandbox.usernsRestricted).toBe(false);
  });

  it("detects Windows OpenCode CLI, Desktop, and Windows Terminal and builds safe handoff plans", async () => {
    const existing = new Set([
      "C:\\Users\\efe\\.opencode\\bin\\opencode.exe",
      "C:\\Users\\efe\\AppData\\Local\\Programs\\OpenCode\\OpenCode.exe",
      "C:\\Users\\efe\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe",
    ]);

    const detected = await detectOpenCodeInstall({
      platform: "win32",
      homeDir: "C:\\Users\\efe",
      env: {
        PATH: "C:\\Users\\efe\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Windows\\System32",
        LOCALAPPDATA: "C:\\Users\\efe\\AppData\\Local",
        APPDATA: "C:\\Users\\efe\\AppData\\Roaming",
      },
      isExecutable: (p) => existing.has(p),
    });

    expect(detected.cliPath).toBe(
      "C:\\Users\\efe\\.opencode\\bin\\opencode.exe",
    );
    expect(detected.desktopCommand).toBe(
      "C:\\Users\\efe\\AppData\\Local\\Programs\\OpenCode\\OpenCode.exe",
    );
    expect(detected.terminalCommand).toBe(
      "C:\\Users\\efe\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe",
    );
    expect(detected.needsChoice).toBe(true);

    const wtPlan = resolveHandoffPlan({
      sessionId: "sess-win-1",
      workspaceDir: "C:\\Users\\efe\\code",
      preference: "cli",
      detected,
    });
    expect(wtPlan).toEqual({
      target: "cli",
      command: "C:\\Users\\efe\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe",
      args: [
        "-d",
        "C:\\Users\\efe\\code",
        "--",
        "C:\\Users\\efe\\.opencode\\bin\\opencode.exe",
        "--session",
        "sess-win-1",
      ],
      cwd: "C:\\Users\\efe\\code",
    });

    const pwshPlan = resolveHandoffPlan({
      sessionId: "sess-win-1",
      workspaceDir: "C:\\Users\\efe\\code",
      preference: "cli",
      terminalOverride: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      detected,
    });
    expect(pwshPlan.command).toBe("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
    expect(pwshPlan.args).toEqual([
      "-NoExit",
      "-Command",
      "& 'C:\\Users\\efe\\.opencode\\bin\\opencode.exe' --session 'sess-win-1'",
    ]);

    // .cmd wrapper launches via cmd.exe /c with shell: false
    const spawnMock = vi.fn(() => ({ unref: vi.fn(), on: vi.fn() }));
    launchHandoff(
      {
        target: "cli",
        command: "C:\\Users\\efe\\AppData\\Roaming\\npm\\opencode.cmd",
        args: ["--session", "sess-win-1"],
        cwd: "C:\\Users\\efe",
      },
      spawnMock,
    );
    expect(spawnMock).toHaveBeenCalledWith(
      "cmd.exe",
      [
        "/c",
        "C:\\Users\\efe\\AppData\\Roaming\\npm\\opencode.cmd",
        "--session",
        "sess-win-1",
      ],
      expect.objectContaining({ detached: true, shell: false }),
    );
  });

  it("manages Windows Registry autostart and skips .desktop files", async () => {
    expect(
      await ensureDesktopEntry("C:\\tux-select.mjs", { platform: "win32" }),
    ).toBe("");

    const regCalls: Array<{ file: string; args: readonly string[] }> = [];
    const execReg = vi.fn(async (file: string, args: readonly string[]) => {
      regCalls.push({ file, args });
      if (args[0] === "query") {
        return {
          stdout: "    TuxSelect    REG_SZ    \"C:\\electron.exe\" \"C:\\main.js\"",
          stderr: "",
        };
      }
      return { stdout: "", stderr: "" };
    });

    const enabled = await setAutostart(true, "C:\\tux-select.mjs", {
      platform: "win32",
      electronBinary: "C:\\electron.exe",
      mainEntry: "C:\\main.js",
      execReg,
    });
    expect(enabled).toBe(true);
    expect(regCalls[0]?.args).toEqual([
      "add",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
      "/v",
      "TuxSelect",
      "/t",
      "REG_SZ",
      "/d",
      "\"C:\\electron.exe\" \"C:\\main.js\"",
      "/f",
    ]);

    expect(await isAutostartEnabled({ platform: "win32", execReg })).toBe(true);

    const disabled = await setAutostart(false, "C:\\tux-select.mjs", {
      platform: "win32",
      execReg,
    });
    expect(disabled).toBe(false);
    expect(regCalls.at(-1)?.args).toContain("delete");
  });

  it("uses safeStorage directly without invoking secret-tool on Windows and prints clean Windows doctor report", async () => {
    const runSecretTool = vi.fn();
    const store = createSecretStore({
      platform: "win32",
      runSecretTool,
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString("utf8"),
      },
    });
    expect(await store.getSttApiKey()).toBeNull();
    expect(runSecretTool).not.toHaveBeenCalled();

    const winEnv = await detectLinuxEnvironment({}, undefined, "win32");
    const shortcutMgr = createShortcutManager({
      globalShortcut: {
        register: () => false,
        unregisterAll: () => {},
      },
      environment: winEnv,
      onTrigger: () => {},
      log: () => {},
    });
    const winXRes = await shortcutMgr.register("Super+X");
    expect(winXRes.registered).toBe(false);
    expect(winXRes.fallbackHint).toContain("Win+X");

    const formatted = formatDoctorReport({
      version: "2.0.0",
      environment: winEnv,
      daemonRunning: true,
      socketPath: "\\\\.\\pipe\\tux-select-efe",
      daemonLogPath: "C:\\Users\\efe\\AppData\\Local\\tux-select\\daemon.log",
      sandboxStatus: {
        usernsRestricted: false,
        suidSandboxReady: true,
        appArmorProfilePresent: false,
        needsNoSandboxFallback: false,
      },
      desktopId: "dev.dethrandir.TuxSelect",
      desktopEntryPath: "",
      desktopEntryExists: false,
      autostartEnabled: true,
      configPath: "C:\\Users\\efe\\AppData\\Roaming\\tux-select\\config.json",
      shortcut: "Alt+X",
      language: "tr",
      openCodeStatus: { status: "connected", url: "http://127.0.0.1:49374" },
      detectedInstall: {
        cliPath: "C:\\Users\\efe\\.opencode\\bin\\opencode.exe",
        desktopCommand: null,
        terminalCommand: "C:\\WindowsApps\\wt.exe",
        needsChoice: false,
      },
      sttConfigured: false,
      hasSttApiKey: false,
      cliPath: "C:\\npm\\tux-select.mjs",
    });

    expect(formatted).toContain("Session: windows");
    expect(formatted).toContain("\\\\.\\pipe\\tux-select-efe");
    expect(formatted).not.toContain("AppArmor userns");
    expect(formatted).not.toContain("GlobalShortcuts:");
    expect(formatted).not.toContain("Desktop entry:");
  });
});
