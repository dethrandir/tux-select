import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const APPARMOR_USERNS_PROC_PATH =
  "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const APPARMOR_PROFILE_PATH = "/etc/apparmor.d/tux-select";

export interface LinuxSandboxStatus {
  usernsRestricted: boolean;
  suidSandboxReady: boolean;
  appArmorProfilePresent: boolean;
  needsNoSandboxFallback: boolean;
}

export interface SandboxDetectDeps {
  platform?: NodeJS.Platform;
  readProcUserns?: () => Promise<string | null>;
  statSandbox?: (
    sandboxPath: string,
  ) => Promise<{ uid: number; mode: number } | null>;
  readAppArmorProfile?: () => Promise<string | null>;
}

/** Resolves the daemon log file path (XDG state dir on Linux, `%LOCALAPPDATA%` on Windows). */
export function resolveDaemonLogPath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const resolvedHome =
    homeDir ?? (env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir());
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    const baseDir =
      localAppData && localAppData.length > 0
        ? localAppData
        : path.win32.join(resolvedHome, "AppData", "Local");
    return path.win32.join(baseDir, "tux-select", "daemon.log");
  }
  const xdgStateHome = env.XDG_STATE_HOME?.trim();
  const baseDir =
    xdgStateHome && path.isAbsolute(xdgStateHome)
      ? xdgStateHome
      : path.join(resolvedHome, ".local", "state");
  return path.join(baseDir, "tux-select", "daemon.log");
}

/**
 * Generates an optional Ubuntu AppArmor 4.0 profile allowing unprivileged user
 * namespaces for the given Electron binary path.
 */
export function buildAppArmorProfile(electronBinaryPath: string): string {
  const escapedPath = electronBinaryPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return [
    "abi <abi/4.0>,",
    "include <tunables/global>",
    "",
    `profile "tux-select" "${escapedPath}" flags=(unconfined) {`,
    "  userns,",
    "  include if exists <local/tux-select>",
    "}",
    "",
  ].join("\n");
}

async function defaultReadFileOrNull(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function defaultStatSandbox(
  sandboxPath: string,
): Promise<{ uid: number; mode: number } | null> {
  try {
    const info = await stat(sandboxPath);
    return { uid: info.uid, mode: info.mode };
  } catch {
    return null;
  }
}

/**
 * Detects whether Linux AppArmor restricts unprivileged user namespaces
 * (e.g. Ubuntu 24.04+/26.04) without a configured SUID `chrome-sandbox` or
 * matching `/etc/apparmor.d/tux-select` profile.
 */
export async function detectLinuxSandboxStatus(
  electronBinaryPath?: string | null,
  deps: SandboxDetectDeps = {},
): Promise<LinuxSandboxStatus> {
  const platform = deps.platform ?? process.platform;
  if (platform !== "linux") {
    return {
      usernsRestricted: false,
      suidSandboxReady: true,
      appArmorProfilePresent: false,
      needsNoSandboxFallback: false,
    };
  }

  const readProc =
    deps.readProcUserns ?? (() => defaultReadFileOrNull(APPARMOR_USERNS_PROC_PATH));
  const statSandbox = deps.statSandbox ?? defaultStatSandbox;
  const readProfile =
    deps.readAppArmorProfile ??
    (() => defaultReadFileOrNull(APPARMOR_PROFILE_PATH));

  const procRaw = await readProc();
  const usernsRestricted = procRaw?.trim() === "1";

  if (!usernsRestricted) {
    return {
      usernsRestricted: false,
      suidSandboxReady: false,
      appArmorProfilePresent: false,
      needsNoSandboxFallback: false,
    };
  }

  const sandboxPath = electronBinaryPath
    ? path.join(path.dirname(electronBinaryPath), "chrome-sandbox")
    : null;
  const sandboxStat = sandboxPath ? await statSandbox(sandboxPath) : null;
  const suidSandboxReady = Boolean(
    sandboxStat &&
      sandboxStat.uid === 0 &&
      (sandboxStat.mode & 0o4000) !== 0,
  );

  const profileContent = await readProfile();
  const appArmorProfilePresent = Boolean(
    profileContent &&
      profileContent.includes("userns") &&
      (!electronBinaryPath || profileContent.includes(electronBinaryPath)),
  );

  return {
    usernsRestricted: true,
    suidSandboxReady,
    appArmorProfilePresent,
    needsNoSandboxFallback: !suidSandboxReady && !appArmorProfilePresent,
  };
}
