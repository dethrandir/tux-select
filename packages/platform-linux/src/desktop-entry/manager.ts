import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const APP_DESKTOP_ID = "dev.dethrandir.TuxSelect";

/** Optional XDG Base Directory and icon overrides for desktop entry and autostart management. */
export interface XdgDirs {
  dataHome?: string;
  configHome?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  iconPath?: string;
}

const RESERVED_EXEC_CHARS_RE = /[\s"'\\><~|&;$*?#()`]/;

function resolveHomeDir(dirs?: XdgDirs): string {
  const env = dirs?.env ?? process.env;
  return dirs?.homeDir?.trim() || env.HOME?.trim() || os.homedir();
}

function resolveXdgDir(
  override: string | undefined,
  envVar: "XDG_DATA_HOME" | "XDG_CONFIG_HOME",
  fallbackSubdirs: readonly string[],
  dirs?: XdgDirs,
): string {
  const trimmedOverride = override?.trim();
  if (trimmedOverride) {
    return trimmedOverride;
  }

  const env = dirs?.env ?? process.env;
  const envValue = env[envVar]?.trim();
  if (envValue) {
    return envValue;
  }

  return path.join(resolveHomeDir(dirs), ...fallbackSubdirs);
}

function getDesktopEntryPath(dirs?: XdgDirs): string {
  const dataHome = resolveXdgDir(
    dirs?.dataHome,
    "XDG_DATA_HOME",
    [".local", "share"],
    dirs,
  );
  return path.join(dataHome, "applications", `${APP_DESKTOP_ID}.desktop`);
}

function getAutostartEntryPath(dirs?: XdgDirs): string {
  const configHome = resolveXdgDir(
    dirs?.configHome,
    "XDG_CONFIG_HOME",
    [".config"],
    dirs,
  );
  return path.join(configHome, "autostart", `${APP_DESKTOP_ID}.desktop`);
}

/**
 * Quotes and escapes an executable path according to the freedesktop Desktop
 * Entry `Exec` key specification when it contains whitespace or reserved tokens.
 */
function formatDesktopExecArg(arg: string): string {
  const withEscapedPercent = arg.replace(/%/g, "%%");
  if (
    withEscapedPercent.length === 0 ||
    RESERVED_EXEC_CHARS_RE.test(withEscapedPercent)
  ) {
    const escaped = withEscapedPercent
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\$/g, "\\$")
      .replace(/`/g, "\\`");
    return `"${escaped}"`;
  }
  return withEscapedPercent;
}

function buildDesktopEntryContent(execPath: string, iconPath?: string): string {
  const normalized = execPath.trim();
  if (normalized.length === 0 || /[\r\n\0]/.test(execPath)) {
    throw new Error("execPath must be a non-empty single-line executable path");
  }

  const normalizedIcon = iconPath?.trim();
  if (normalizedIcon && /[\r\n\0]/.test(normalizedIcon)) {
    throw new Error("iconPath must be a single-line path");
  }

  const lines = [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Tux Select",
    "Comment=Linux desktop AI overlay powered by OpenCode",
    `Exec=${formatDesktopExecArg(normalized)} start`,
  ];
  if (normalizedIcon) {
    lines.push(`Icon=${normalizedIcon}`);
  }
  lines.push(
    "Terminal=false",
    `StartupWMClass=${APP_DESKTOP_ID}`,
    "Categories=Utility;",
    "",
  );

  return lines.join("\n");
}

function isEntryDisabledByKeys(content: string): boolean {
  let inDesktopEntry = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      if (inDesktopEntry) {
        break;
      }
      inDesktopEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inDesktopEntry) {
      continue;
    }

    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1).trim().toLowerCase();

    if (key === "Hidden" && value === "true") {
      return true;
    }
    if (key === "X-GNOME-Autostart-enabled" && value === "false") {
      return true;
    }
  }

  return false;
}

async function writeDesktopFile(
  filePath: string,
  execPath: string,
  iconPath?: string,
): Promise<void> {
  const content = buildDesktopEntryContent(execPath, iconPath);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, { encoding: "utf8", mode: 0o644 });
}

/**
 * Writes `~/.local/share/applications/dev.dethrandir.TuxSelect.desktop` (or the
 * configured `XDG_DATA_HOME` equivalent) and returns the written file path.
 */
export async function ensureDesktopEntry(
  execPath: string,
  dirs?: XdgDirs,
): Promise<string> {
  const filePath = getDesktopEntryPath(dirs);
  await writeDesktopFile(filePath, execPath, dirs?.iconPath);
  return filePath;
}

/**
 * Enables or disables XDG autostart by writing or removing
 * `~/.config/autostart/dev.dethrandir.TuxSelect.desktop`.
 */
export async function setAutostart(
  enabled: boolean,
  execPath: string,
  dirs?: XdgDirs,
): Promise<boolean> {
  const filePath = getAutostartEntryPath(dirs);

  if (!enabled) {
    await rm(filePath, { force: true });
    return false;
  }

  await writeDesktopFile(filePath, execPath, dirs?.iconPath);
  return true;
}

/** Checks whether the XDG autostart entry exists and is not disabled. */
export async function isAutostartEnabled(dirs?: XdgDirs): Promise<boolean> {
  const filePath = getAutostartEntryPath(dirs);

  try {
    const content = await readFile(filePath, "utf8");
    return !isEntryDisabledByKeys(content);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
      return false;
    }
    throw error;
  }
}
