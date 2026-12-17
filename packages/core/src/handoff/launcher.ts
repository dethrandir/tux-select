import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import * as path from "node:path";
import type { AppConfig } from "../config/schema.js";
import {
  type DetectedOpenCodeInstall,
  tokenizeCommand,
} from "./detector.js";

/** Machine-readable failure codes for OpenCode handoff resolution. */
export type HandoffErrorCode = "not_installed" | "no_terminal" | "invalid_input";

/** Typed error thrown when resolving a handoff plan cannot succeed. */
export class HandoffError extends Error {
  readonly code: HandoffErrorCode;

  constructor(code: HandoffErrorCode, message?: string, options?: ErrorOptions) {
    super(message ?? `Handoff error (${code})`, options);
    this.name = "HandoffError";
    this.code = code;
  }
}

/** Configured preference for which OpenCode surface to open. */
export type HandoffTargetPreference = AppConfig["opencode"]["handoffTarget"];

/** Concrete target chosen after evaluating availability and preference. */
export type ResolvedHandoffTarget = "cli" | "desktop";

/** Inputs required to construct a safe spawn plan for OpenCode handoff. */
export interface ResolveHandoffPlanInput {
  sessionId: string;
  workspaceDir: string;
  preference: HandoffTargetPreference;
  terminalOverride?: string;
  detected: DetectedOpenCodeInstall;
}

/** Argument-array launch specification executed without shell interpolation. */
export interface HandoffPlan {
  target: ResolvedHandoffTarget;
  command: string;
  args: string[];
  cwd: string;
}

/** Spawn implementation signature accepted by {@link launchHandoff}. */
export type SpawnImpl = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => Pick<ChildProcess, "unref"> & Partial<Pick<ChildProcess, "on">>;

const FLATPAK_TERMINAL_IDS: Record<string, string> = {
  "org.wezfurlong.wezterm": "wezterm",
  "org.gnome.Terminal": "gnome-terminal",
  "org.gnome.Console": "kgx",
  "app.devsuite.Ptyxis": "ptyxis",
  "org.kde.konsole": "konsole",
  "org.xfce.terminal": "xfce4-terminal",
  "com.mitchellh.ghostty": "ghostty",
};

function resolveTerminalIdentity(
  command: string,
  prefixArgs: readonly string[],
): string {
  const base = path.win32
    .basename(command)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/i, "");
  if (base === "flatpak" && prefixArgs[0] === "run") {
    const appId = prefixArgs.slice(1).find((arg) => !arg.startsWith("-"));
    if (appId) {
      return FLATPAK_TERMINAL_IDS[appId] ?? appId.split(".").pop()!.toLowerCase();
    }
  }
  return base;
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

function hasTrailingExecSeparator(args: readonly string[]): boolean {
  const last = args[args.length - 1];
  return last === "-e" || last === "-x" || last === "--";
}

function ensureTrailingFlag(
  args: readonly string[],
  flag: string,
): string[] {
  return args[args.length - 1] === flag ? [...args] : [...args, flag];
}

function buildTerminalArgs(
  terminalCommand: string,
  prefixArgs: readonly string[],
  cliPath: string,
  sessionId: string,
  workspaceDir: string,
): string[] {
  const identity = resolveTerminalIdentity(terminalCommand, prefixArgs);
  const opencodeCmd = [cliPath, "--session", sessionId];

  switch (identity) {
    case "wt":
      return [...prefixArgs, "-d", workspaceDir, "--", ...opencodeCmd];

    case "pwsh":
    case "powershell":
      return [
        ...prefixArgs,
        "-NoExit",
        "-Command",
        `& '${escapePowerShellSingleQuoted(cliPath)}' --session '${escapePowerShellSingleQuoted(sessionId)}'`,
      ];

    case "cmd":
      return [...prefixArgs, "/k", ...opencodeCmd];

    case "kitty":
    case "foot":
      return [...prefixArgs, ...opencodeCmd];

    case "gnome-terminal":
    case "gnome-terminal.real":
    case "kgx":
    case "ptyxis":
    case "mate-terminal":
      return [...ensureTrailingFlag(prefixArgs, "--"), ...opencodeCmd];

    case "wezterm":
    case "wezterm-gui": {
      const withStart = prefixArgs.includes("start")
        ? [...prefixArgs]
        : ["start", ...prefixArgs];
      return [...ensureTrailingFlag(withStart, "--"), ...opencodeCmd];
    }

    case "xfce4-terminal":
    case "terminator":
      return [...ensureTrailingFlag(prefixArgs, "-x"), ...opencodeCmd];

    case "konsole":
    case "alacritty":
    case "ghostty":
    case "xterm":
    case "uxterm":
    case "rxvt":
    case "urxvt":
    case "st":
    case "lxterminal":
    case "x-terminal-emulator":
    default:
      return hasTrailingExecSeparator(prefixArgs)
        ? [...prefixArgs, ...opencodeCmd]
        : [...prefixArgs, "-e", ...opencodeCmd];
  }
}

function resolveTarget(
  preference: HandoffTargetPreference,
  detected: DetectedOpenCodeInstall,
): ResolvedHandoffTarget {
  const hasCli = detected.cliPath !== null && detected.cliPath.trim().length > 0;
  const hasDesktop =
    detected.desktopCommand !== null && detected.desktopCommand.trim().length > 0;

  if (!hasCli && !hasDesktop) {
    throw new HandoffError(
      "not_installed",
      "Neither OpenCode CLI nor OpenCode Desktop is installed.",
    );
  }

  if (preference === "desktop") {
    return hasDesktop ? "desktop" : "cli";
  }
  if (preference === "cli") {
    return hasCli ? "cli" : "desktop";
  }
  return hasDesktop ? "desktop" : "cli";
}

/**
 * Resolves the concrete OpenCode handoff target and builds a shell-free
 * `{ command, args, cwd }` launch plan.
 */
export function resolveHandoffPlan(
  input: ResolveHandoffPlanInput,
): HandoffPlan {
  if (input.sessionId.trim().length === 0) {
    throw new HandoffError(
      "invalid_input",
      "sessionId must be a non-empty string.",
    );
  }
  if (input.workspaceDir.trim().length === 0) {
    throw new HandoffError(
      "invalid_input",
      "workspaceDir must be a non-empty string.",
    );
  }

  const target = resolveTarget(input.preference, input.detected);

  if (target === "desktop") {
    const desktopTokens = tokenizeCommand(input.detected.desktopCommand ?? "");
    const desktopCommand = desktopTokens[0];
    if (!desktopCommand) {
      throw new HandoffError(
        "not_installed",
        "OpenCode Desktop command is empty.",
      );
    }
    return {
      target: "desktop",
      command: desktopCommand,
      args: [...desktopTokens.slice(1), "--session", input.sessionId],
      cwd: input.workspaceDir,
    };
  }

  const cliPath = input.detected.cliPath;
  if (!cliPath) {
    throw new HandoffError("not_installed", "OpenCode CLI is not installed.");
  }

  const rawTerminal =
    input.terminalOverride?.trim() ||
    input.detected.terminalCommand?.trim() ||
    "";
  const terminalTokens = tokenizeCommand(rawTerminal);
  const terminalCommand = terminalTokens[0];
  if (!terminalCommand) {
    throw new HandoffError(
      "no_terminal",
      "No terminal emulator was detected and no terminalOverride was configured.",
    );
  }

  return {
    target: "cli",
    command: terminalCommand,
    args: buildTerminalArgs(
      terminalCommand,
      terminalTokens.slice(1),
      cliPath,
      input.sessionId,
      input.workspaceDir,
    ),
    cwd: input.workspaceDir,
  };
}

/**
 * Launches a resolved handoff plan as a detached background process with
 * `stdio: "ignore"` and `shell: false`, then unrefs the child handle.
 */
export function launchHandoff(
  plan: HandoffPlan,
  spawnImpl: SpawnImpl = spawn,
): void {
  const isBatchScript = /\.(cmd|bat)$/i.test(plan.command);
  const command = isBatchScript ? "cmd.exe" : plan.command;
  const args = isBatchScript
    ? ["/c", plan.command, ...plan.args]
    : [...plan.args];

  const child = spawnImpl(command, args, {
    cwd: plan.cwd,
    detached: true,
    stdio: "ignore",
    shell: false,
  });
  child.on?.("error", () => {
    // Detached handoff launches must not raise unhandled async process errors.
  });
  child.unref();
}
