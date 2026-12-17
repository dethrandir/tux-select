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

/** Injectable filesystem and environment probes for {@link detectOpenCodeInstall}. */
export interface ProbeDeps {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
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

async function defaultIsExecutable(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return false;
    }
    await fs.access(filePath, fsConstants.X_OK);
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

/**
 * Splits a command string into argv tokens respecting single quotes,
 * double quotes, and backslash escapes without invoking a shell.
 */
export function tokenizeCommand(raw: string): string[] {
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
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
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

    if (ch === "\\" && i + 1 < raw.length) {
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
export function formatCommandTokens(tokens: readonly string[]): string {
  return tokens
    .map((token) => {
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

async function resolveExecutable(
  command: string,
  pathEnv: string | undefined,
  pathDelimiter: string,
  isExecutable: (filePath: string) => Promise<boolean> | boolean,
): Promise<string | null> {
  if (!command) {
    return null;
  }
  if (command.includes("/")) {
    return (await isExecutable(command)) ? command : null;
  }
  const searchDirs = (pathEnv ?? "").split(pathDelimiter).filter(Boolean);
  for (const dir of searchDirs) {
    const candidate = path.join(dir, command);
    if (await isExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function detectCliPath(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  pathDelimiter: string,
  isExecutable: (filePath: string) => Promise<boolean> | boolean,
): Promise<string | null> {
  const fromPath = await resolveExecutable(
    "opencode",
    env.PATH,
    pathDelimiter,
    isExecutable,
  );
  if (fromPath) {
    return fromPath;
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
): Promise<string | null> {
  const fromPath = await resolveExecutable(
    "opencode-desktop",
    env.PATH,
    pathDelimiter,
    isExecutable,
  );
  if (fromPath) {
    return fromPath;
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
): Promise<string | null> {
  const envTerminal = env.TERMINAL?.trim();
  if (envTerminal) {
    const tokens = tokenizeCommand(envTerminal);
    const bin = tokens[0];
    if (bin) {
      const resolved = await resolveExecutable(
        bin,
        env.PATH,
        pathDelimiter,
        isExecutable,
      );
      if (resolved) {
        return formatCommandTokens([resolved, ...tokens.slice(1)]);
      }
    }
  }

  for (const terminal of KNOWN_TERMINAL_COMMANDS) {
    const resolved = await resolveExecutable(
      terminal,
      env.PATH,
      pathDelimiter,
      isExecutable,
    );
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

/**
 * Probes the host environment for OpenCode CLI, OpenCode Desktop, and a
 * supported Linux terminal emulator.
 */
export async function detectOpenCodeInstall(
  deps: ProbeDeps = {},
): Promise<DetectedOpenCodeInstall> {
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? (env.HOME?.trim() || os.homedir());
  const pathDelimiter = deps.pathDelimiter ?? path.delimiter;
  const isExecutable = deps.isExecutable ?? defaultIsExecutable;
  const readDir = deps.readDir ?? defaultReadDir;
  const readFile = deps.readFile ?? defaultReadFile;

  const [cliPath, desktopCommand, terminalCommand] = await Promise.all([
    detectCliPath(env, homeDir, pathDelimiter, isExecutable),
    detectDesktopCommand(
      env,
      homeDir,
      pathDelimiter,
      isExecutable,
      readDir,
      readFile,
    ),
    detectTerminalCommand(env, pathDelimiter, isExecutable),
  ]);

  return {
    cliPath,
    desktopCommand,
    terminalCommand,
    needsChoice: cliPath !== null && desktopCommand !== null,
  };
}
