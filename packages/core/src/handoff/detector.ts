import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Known Linux terminal emulators checked in priority order when `$TERMINAL`
 * is unset or unavailable.
 */
export const KNOWN_TERMINAL_COMMANDS = [
  "konsole",
  "kitty",
  "alacritty",
  "ghostty",
  "wezterm",
  "foot",
  "gnome-terminal",
  "xfce4-terminal",
  "xterm",
] as const;

/** Known Windows terminal emulators checked in priority order. */
export const KNOWN_WINDOWS_TERMINAL_COMMANDS = [
  "wt",
  "pwsh",
  "powershell",
  "cmd",
] as const;

/** Injectable filesystem and environment probes for {@link detectOpenCodeInstall}. */
export interface ProbeDeps {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
  pathDelimiter?: string;
  isExecutable?: (filePath: string) => Promise<boolean> | boolean;
  readDir?: (dirPath: string) => Promise<string[]> | string[];
  readFile?: (filePath: string) => Promise<string> | string;
}

/** Detected OpenCode CLI, OpenCode Desktop, and Linux terminal installation details. */
export interface DetectedOpenCodeInstall {
  cliPath: string | null;
  desktopCommand: string | null;
  terminalCommand: string | null;
  needsChoice: boolean;
}

async function defaultIsExecutable(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return false;
    }
    await fs.access(
      filePath,
      platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}

async function defaultReadDir(dirPath: string): Promise<string[]> {
  try {
    return await fs.readdir(dirPath);
  } catch {
    return [];
  }
}

async function defaultReadFile(filePath: string): Promise<string> {
  return fs.readFile(filePath, "utf8");
}

function looksLikeWindowsCommand(
  raw: string,
  platform: NodeJS.Platform,
): boolean {
  return platform === "win32" || /(?:^|[\s"])[A-Za-z]:\\/.test(raw);
}

/**
 * Splits a command string into argv tokens respecting quotes and escapes
 * without invoking a shell. Preserves Windows backslash path separators.
 */
export function tokenizeCommand(
  raw: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const trimmed = raw.trim();
  // Unquoted Windows executable paths often contain spaces (e.g. "C:\Program Files\...\pwsh.exe").
  // Preserve the full executable path up through its .exe/.cmd/.bat extension before tokenizing trailing args.
  const unquotedWinExe = /^([A-Za-z]:\\[^"']+?\.(?:exe|cmd|bat))(?:\s+(.*))?$/i.exec(
    trimmed,
  );
  if (unquotedWinExe?.[1]) {
    const rest = unquotedWinExe[2]?.trim();
    return rest
      ? [unquotedWinExe[1], ...tokenizeCommand(rest, "win32")]
      : [unquotedWinExe[1]];
  }

  const isWin = looksLikeWindowsCommand(raw, platform);
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && i + 1 < raw.length) {
        const next = raw[i + 1]!;
        if (isWin) {
          if (next === '"') {
            current += '"';
            i += 1;
          } else {
            current += ch;
          }
        } else if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (!isWin && ch === "\\" && i + 1 < raw.length) {
      current += raw[i + 1]!;
      i += 1;
      inToken = true;
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (inToken) {
    tokens.push(current);
  }

  return tokens;
}

/** Formats argv tokens back into a single command string, quoting tokens containing whitespace. */
export function formatCommandTokens(
  tokens: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string {
  return tokens
    .map((token) => {
      if (platform === "win32") {
        if (token.length === 0 || /[\s"]/.test(token)) {
          return `"${token.replace(/"/g, '\\"')}"`;
        }
        return token;
      }
      if (token.length === 0 || /[\s"'\\]/.test(token)) {
        return `"${token.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      }
      return token;
    })
    .join(" ");
}

const XDG_FIELD_CODE_RE = /^%[fFuUdDnNickvm]$/;

function parseDesktopExec(content: string): string | null {
  let inDesktopEntry = false;
  let typeValue: string | undefined;
  let hiddenValue: string | undefined;
  let terminalValue: string | undefined;
  let execValue: string | undefined;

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
    const value = line.slice(eqIndex + 1).trim();

    if (key === "Type") {
      typeValue = value;
    } else if (key === "Hidden") {
      hiddenValue = value.toLowerCase();
    } else if (key === "Terminal") {
      terminalValue = value.toLowerCase();
    } else if (key === "Exec") {
      execValue = value;
    }
  }

  if (hiddenValue === "true" || terminalValue === "true") {
    return null;
  }
  if (typeValue !== undefined && typeValue !== "Application") {
    return null;
  }
  if (!execValue) {
    return null;
  }

  const rawTokens = tokenizeCommand(execValue)
    .filter((token) => !XDG_FIELD_CODE_RE.test(token))
    .map((token) => token.replace(/%%/g, "%"));

  // Strip leading `env` wrapper and `VAR=VALUE` assignments if present.
  let startIndex = 0;
  if (
    rawTokens[0] &&
    (rawTokens[0] === "env" || path.basename(rawTokens[0]) === "env")
  ) {
    startIndex = 1;
    while (
      startIndex < rawTokens.length &&
      /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawTokens[startIndex]!)
    ) {
      startIndex += 1;
    }
  }

  const commandTokens = rawTokens.slice(startIndex);
  if (commandTokens.length === 0) {
    return null;
  }

  return formatCommandTokens(commandTokens);
}

function getEnvPath(env: NodeJS.ProcessEnv): string | undefined {
  return env.PATH ?? env.Path;
}

function getWindowsPathExts(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATHEXT?.trim();
  const list = raw
    ? raw
        .split(";")
        .map((ext) => ext.trim().toLowerCase())
        .filter(Boolean)
    : [".exe", ".cmd", ".bat", ".com"];
  return Array.from(new Set(list));
}

async function resolveExecutable(
  command: string,
  env: NodeJS.ProcessEnv,
  pathDelimiter: string,
  isExecutable: (filePath: string) => Promise<boolean> | boolean,
  platform: NodeJS.Platform,
): Promise<string | null> {
  if (!command) {
    return null;
  }
  const pathApi = platform === "win32" ? path.win32 : path;
  const pathEnv = getEnvPath(env);
  const exts = platform === "win32" ? getWindowsPathExts(env) : [];
  const hasWinExt =
    platform === "win32" && /\.[A-Za-z0-9]+$/.test(command);

  const checkWithExts = async (basePath: string): Promise<string | null> => {
    if (platform !== "win32" || hasWinExt) {
      return (await isExecutable(basePath)) ? basePath : null;
    }
    for (const ext of exts) {
      const candidate = `${basePath}${ext}`;
      if (await isExecutable(candidate)) {
        return candidate;
      }
    }
    return (await isExecutable(basePath)) ? basePath : null;
  };

  if (command.includes("/") || (platform === "win32" && command.includes("\\"))) {
    return checkWithExts(command);
  }

  const searchDirs = (pathEnv ?? "").split(pathDelimiter).filter(Boolean);
  for (const dir of searchDirs) {
    const found = await checkWithExts(pathApi.join(dir, command));
    if (found) {
      return found;
    }
  }
  return null;
}

async function detectCliPath(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  pathDelimiter: string,
  isExecutable: (filePath: string) => Promise<boolean> | boolean,
  platform: NodeJS.Platform,
): Promise<string | null> {
  const fromPath = await resolveExecutable(
    "opencode",
    env,
    pathDelimiter,
    isExecutable,
    platform,
  );
  if (fromPath) {
    return fromPath;
  }

  if (platform === "win32") {
    const localAppData =
      env.LOCALAPPDATA?.trim() || path.win32.join(homeDir, "AppData", "Local");
    const appData =
      env.APPDATA?.trim() || path.win32.join(homeDir, "AppData", "Roaming");
    const winCandidates = [
      path.win32.join(homeDir, ".opencode", "bin", "opencode.exe"),
      path.win32.join(localAppData, "Programs", "OpenCode", "opencode.exe"),
      path.win32.join(localAppData, "opencode", "bin", "opencode.exe"),
      path.win32.join(appData, "npm", "opencode.cmd"),
      path.win32.join(homeDir, "scoop", "shims", "opencode.exe"),
    ];
    for (const candidate of winCandidates) {
      if (await isExecutable(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  const candidates = [
    path.join(homeDir, ".opencode", "bin", "opencode"),
    path.join(homeDir, ".local", "bin", "opencode"),
    "/usr/local/bin/opencode",
    "/usr/bin/opencode",
  ];
  for (const candidate of candidates) {
    if (await isExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function detectDesktopCommand(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  pathDelimiter: string,
  isExecutable: (filePath: string) => Promise<boolean> | boolean,
  readDir: (dirPath: string) => Promise<string[]> | string[],
  readFile: (filePath: string) => Promise<string> | string,
  platform: NodeJS.Platform,
): Promise<string | null> {
  const fromPath = await resolveExecutable(
    "opencode-desktop",
    env,
    pathDelimiter,
    isExecutable,
    platform,
  );
  if (fromPath) {
    return fromPath;
  }

  if (platform === "win32") {
    const localAppData =
      env.LOCALAPPDATA?.trim() || path.win32.join(homeDir, "AppData", "Local");
    const programFiles = env.ProgramFiles?.trim() || "C:\\Program Files";
    const winCandidates = [
      path.win32.join(localAppData, "Programs", "OpenCode", "OpenCode.exe"),
      path.win32.join(localAppData, "OpenCode", "OpenCode.exe"),
      path.win32.join(programFiles, "OpenCode", "OpenCode.exe"),
    ];
    for (const candidate of winCandidates) {
      if (await isExecutable(candidate)) {
        return formatCommandTokens([candidate], "win32");
      }
    }
    return null;
  }

  const xdgDataHome =
    env.XDG_DATA_HOME && env.XDG_DATA_HOME.trim().length > 0
      ? env.XDG_DATA_HOME.trim()
      : path.join(homeDir, ".local", "share");

  const applicationDirs = Array.from(
    new Set([
      path.join(xdgDataHome, "applications"),
      "/usr/local/share/applications",
      "/usr/share/applications",
    ]),
  );

  for (const dir of applicationDirs) {
    let entries: string[];
    try {
      entries = await readDir(dir);
    } catch {
      continue;
    }

    const matching = entries
      .filter((name) => name.endsWith(".desktop") && /opencode/i.test(name))
      .sort((a, b) => {
        if (a === "opencode-desktop.desktop") return -1;
        if (b === "opencode-desktop.desktop") return 1;
        return a.localeCompare(b);
      });

    for (const fileName of matching) {
      const fullPath = path.join(dir, fileName);
      try {
        const content = await readFile(fullPath);
        const parsed = parseDesktopExec(content);
        if (parsed) {
          return parsed;
        }
      } catch {
        // Ignore unreadable desktop entries and continue probing.
      }
    }
  }

  return null;
}

async function detectTerminalCommand(
  env: NodeJS.ProcessEnv,
  pathDelimiter: string,
  isExecutable: (filePath: string) => Promise<boolean> | boolean,
  platform: NodeJS.Platform,
): Promise<string | null> {
  const envTerminal = env.TERMINAL?.trim();
  if (envTerminal) {
    const tokens = tokenizeCommand(envTerminal, platform);
    const bin = tokens[0];
    if (bin) {
      const resolved = await resolveExecutable(
        bin,
        env,
        pathDelimiter,
        isExecutable,
        platform,
      );
      if (resolved) {
        return formatCommandTokens([resolved, ...tokens.slice(1)], platform);
      }
    }
  }

  const terminals =
    platform === "win32"
      ? KNOWN_WINDOWS_TERMINAL_COMMANDS
      : KNOWN_TERMINAL_COMMANDS;

  for (const terminal of terminals) {
    const resolved = await resolveExecutable(
      terminal,
      env,
      pathDelimiter,
      isExecutable,
      platform,
    );
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

/**
 * Probes the host environment for OpenCode CLI, OpenCode Desktop, and a
 * supported terminal emulator (Linux or Windows).
 */
export async function detectOpenCodeInstall(
  deps: ProbeDeps = {},
): Promise<DetectedOpenCodeInstall> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const homeDir =
    deps.homeDir ??
    (env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir());
  const pathDelimiter =
    deps.pathDelimiter ?? (platform === "win32" ? ";" : path.delimiter);
  const isExecutable =
    deps.isExecutable ?? ((p: string) => defaultIsExecutable(p, platform));
  const readDir = deps.readDir ?? defaultReadDir;
  const readFile = deps.readFile ?? defaultReadFile;

  const [cliPath, desktopCommand, terminalCommand] = await Promise.all([
    detectCliPath(env, homeDir, pathDelimiter, isExecutable, platform),
    detectDesktopCommand(
      env,
      homeDir,
      pathDelimiter,
      isExecutable,
      readDir,
      readFile,
      platform,
    ),
    detectTerminalCommand(env, pathDelimiter, isExecutable, platform),
  ]);

  return {
    cliPath,
    desktopCommand,
    terminalCommand,
    needsChoice: cliPath !== null && desktopCommand !== null,
  };
}
