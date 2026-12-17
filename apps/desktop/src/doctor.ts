import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type AppConfig,
  ConfigStore,
  type ConnectionState,
  type DetectedOpenCodeInstall,
  detectOpenCodeInstall,
  OpenCodeBridge,
} from "@tux-select/core";
import {
  APP_DESKTOP_ID,
  detectLinuxEnvironment,
  getSocketPath,
  isAutostartEnabled,
  type LinuxEnvironment,
  sendIpcCommand,
} from "@tux-select/platform-linux";
import {
  detectLinuxSandboxStatus,
  type LinuxSandboxStatus,
  resolveDaemonLogPath,
} from "./sandbox.js";
import { createSecretStore } from "./secret-store.js";

export interface DoctorReport {
  version: string;
  environment: LinuxEnvironment;
  daemonRunning: boolean;
  socketPath: string;
  daemonLogPath: string;
  sandboxStatus: LinuxSandboxStatus;
  desktopId: string;
  desktopEntryPath: string;
  desktopEntryExists: boolean;
  autostartEnabled: boolean;
  configPath: string;
  shortcut: string;
  language: string;
  openCodeStatus: ConnectionState;
  detectedInstall: DetectedOpenCodeInstall;
  sttConfigured: boolean;
  hasSttApiKey: boolean;
  cliPath: string;
}

export interface DoctorDeps {
  version?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
  cliPath?: string;
  electronBinaryPath?: string | null;
  desktopEntryPath?: string;
  socketPath?: string;
  daemonLogPath?: string;
  detectEnvironment?: () => Promise<LinuxEnvironment>;
  pingDaemon?: (socketPath: string) => Promise<boolean>;
  detectSandboxStatus?: () => Promise<LinuxSandboxStatus>;
  ensureConnected?: () => Promise<ConnectionState>;
  detectInstall?: () => Promise<DetectedOpenCodeInstall>;
  loadConfig?: () => Promise<{ configPath: string; config: AppConfig }>;
  fileExists?: (filePath: string) => Promise<boolean>;
  isAutostartEnabled?: () => Promise<boolean>;
  hasSttApiKey?: () => Promise<boolean>;
}

async function defaultFileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function resolveDefaultDesktopEntryPath(
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string {
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  const baseDataDir =
    xdgDataHome && xdgDataHome.length > 0
      ? xdgDataHome
      : path.join(homeDir, ".local", "share");
  return path.join(baseDataDir, "applications", `${APP_DESKTOP_ID}.desktop`);
}

/** Collects environment, portal, desktop entry, and OpenCode readiness diagnostics. */
export async function collectDoctorReport(
  deps: DoctorDeps = {},
): Promise<DoctorReport> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const homeDir =
    deps.homeDir ??
    (env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir());
  const version = deps.version ?? "2.0.0";
  const desktopEntryPath =
    deps.desktopEntryPath ??
    (platform === "win32"
      ? ""
      : resolveDefaultDesktopEntryPath(env, homeDir));
  const socketPath = deps.socketPath ?? getSocketPath(env, platform);
  const daemonLogPath =
    deps.daemonLogPath ?? resolveDaemonLogPath(env, homeDir, platform);

  const configStore = new ConfigStore({ env, homeDir, platform });
  const secretStore = createSecretStore({ env, platform });
  const openCodeBridge = new OpenCodeBridge();

  const [
    environment,
    daemonRunning,
    sandboxStatus,
    openCodeStatus,
    detectedInstall,
    loadedConfig,
    desktopEntryExists,
    autostartEnabled,
    hasSttApiKey,
  ] = await Promise.all([
    deps.detectEnvironment
      ? deps.detectEnvironment()
      : detectLinuxEnvironment(env, undefined, platform),
    deps.pingDaemon
      ? deps.pingDaemon(socketPath)
      : sendIpcCommand(socketPath, "ping", 400),
    deps.detectSandboxStatus
      ? deps.detectSandboxStatus()
      : detectLinuxSandboxStatus(deps.electronBinaryPath, { platform }),
    deps.ensureConnected
      ? deps.ensureConnected()
      : openCodeBridge.ensureConnected(),
    deps.detectInstall
      ? deps.detectInstall()
      : detectOpenCodeInstall({ env, homeDir, platform }),
    deps.loadConfig
      ? deps.loadConfig()
      : configStore.load().then((config) => ({
          configPath: configStore.getPath(),
          config,
        })),
    deps.fileExists
      ? deps.fileExists(desktopEntryPath)
      : desktopEntryPath
        ? defaultFileExists(desktopEntryPath)
        : Promise.resolve(false),
    deps.isAutostartEnabled
      ? deps.isAutostartEnabled()
      : isAutostartEnabled({ env, homeDir, platform }),
    deps.hasSttApiKey ? deps.hasSttApiKey() : secretStore.hasSttApiKey(),
  ]);

  const sttConfigured =
    loadedConfig.config.voice.baseUrl.trim().length > 0 &&
    loadedConfig.config.voice.model.trim().length > 0;

  return {
    version,
    environment,
    daemonRunning,
    socketPath,
    daemonLogPath,
    sandboxStatus,
    desktopId: APP_DESKTOP_ID,
    desktopEntryPath,
    desktopEntryExists,
    autostartEnabled,
    configPath: loadedConfig.configPath,
    shortcut: loadedConfig.config.shortcut,
    language: loadedConfig.config.language,
    openCodeStatus,
    detectedInstall,
    sttConfigured,
    hasSttApiKey,
    cliPath: deps.cliPath ?? process.argv[1] ?? "tux-select",
  };
}

function formatOpenCodeStatusLine(status: ConnectionState): string {
  switch (status.status) {
    case "connected":
      return `OpenCode service: connected (${status.url})`;
    case "not_installed":
      return `OpenCode service: not_installed — ${status.message} (Install OpenCode CLI first)`;
    case "no_auth":
      return `OpenCode service: no_auth — ${status.message} (Run: opencode auth login)`;
    case "service_error":
      return `OpenCode service: service_error — ${status.message}`;
  }
}

/** Formats a {@link DoctorReport} into a human-readable CLI diagnostic report. */
export function formatDoctorReport(report: DoctorReport): string {
  const { environment, detectedInstall, openCodeStatus } = report;
  const isWindows = environment.sessionType === "windows";
  const lines: string[] = [
    `Tux Select v${report.version} — Doctor`,
    "",
    "Environment",
    `  Session: ${environment.sessionType}`,
    `  Desktop: ${environment.desktop}`,
  ];

  if (!isWindows) {
    lines.push(
      `  GlobalShortcuts: ${environment.portals.globalShortcuts ? "available" : "unavailable"}`,
      `  ScreenCast: ${environment.portals.screenCast ? "available" : "unavailable"}`,
      `  Screenshot: ${environment.portals.screenshot ? "available" : "unavailable"}`,
    );
  }

  if (
    environment.sessionType === "wayland" &&
    !environment.portals.globalShortcuts
  ) {
    lines.push(
      `  Hint: Bind "tux-select trigger" in your ${environment.desktop === "other" ? "compositor" : environment.desktop} shortcut config.`,
    );
  }

  lines.push(
    "",
    "Daemon",
    `  Status: ${report.daemonRunning ? "running" : "stopped"} (${report.socketPath})`,
    `  Log: ${report.daemonLogPath}`,
  );

  if (!isWindows) {
    lines.push(
      `  AppArmor userns: ${
        !report.sandboxStatus.usernsRestricted
          ? "unrestricted"
          : report.sandboxStatus.needsNoSandboxFallback
            ? "restricted (auto --no-sandbox fallback active)"
            : report.sandboxStatus.appArmorProfilePresent
              ? "restricted (AppArmor profile installed)"
              : "restricted (SUID chrome-sandbox ready)"
      }`,
    );
  }

  lines.push("", "Desktop & Config", `  Desktop ID: ${report.desktopId}`);

  if (!isWindows) {
    lines.push(
      `  Desktop entry: ${report.desktopEntryExists ? "installed" : "missing"} (${report.desktopEntryPath})`,
    );
  }

  lines.push(
    `  Autostart: ${report.autostartEnabled ? "enabled" : "disabled"}`,
    `  Config: ${report.configPath}`,
    `  Shortcut: ${report.shortcut}`,
    `  Language: ${report.language}`,
    `  CLI entry: ${report.cliPath}`,
    "",
    "OpenCode",
    `  ${formatOpenCodeStatusLine(openCodeStatus)}`,
    `  OpenCode CLI: ${detectedInstall.cliPath ?? "not found"}`,
    `  OpenCode Desktop: ${detectedInstall.desktopCommand ?? "not found"}`,
    `  Terminal: ${detectedInstall.terminalCommand ?? "not found"}`,
    "",
    "Voice STT",
    `  Endpoint: ${report.sttConfigured ? "configured" : "not configured"}`,
    `  Keyring API key: ${report.hasSttApiKey ? "saved" : "not set"}`,
  );

  return `${lines.join("\n")}\n`;
}

/** Collects diagnostics and returns both the structured report and formatted output. */
export async function runDoctor(
  deps: DoctorDeps = {},
): Promise<{ report: DoctorReport; formatted: string }> {
  const report = await collectDoctorReport(deps);
  return {
    report,
    formatted: formatDoctorReport(report),
  };
}
