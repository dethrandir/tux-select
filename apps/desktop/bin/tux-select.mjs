#!/usr/bin/env node

import { spawn } from "node:child_process";
import fs from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ConfigStore,
  detectLinuxSandboxStatus,
  getSocketPath,
  kdeOzoneArgument,
  resolveDaemonLogPath,
  runDoctor,
  sendIpcCommand,
  setAutostart,
  superviseDaemon,
} from "../dist/cli-runtime.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, "..");
const MAIN_ENTRY = path.join(DESKTOP_DIR, "dist", "main.js");
const APP_ICON_PATH = path.join(DESKTOP_DIR, "assets", "icon.png");
const PKG_JSON_PATH = path.resolve(DESKTOP_DIR, "../../package.json");

const require = createRequire(import.meta.url);

function printHelp() {
  console.log(`Tux Select — Desktop AI overlay powered by OpenCode (Linux & Windows)

Usage:
  tux-select [command] [options]

Commands:
  start                 Start the Tux Select background tray daemon (default)
  trigger               Trigger screen selection overlay (starts daemon if needed)
  settings              Open the Settings window (starts daemon if needed)
  autostart enable      Enable autostart on login
  autostart disable     Disable autostart on login
  doctor                Inspect desktop session, daemon, autostart, and OpenCode

Options:
  --foreground          Run daemon attached to this terminal (useful for debugging)
  --supervised          Keep the Linux login launcher attached and retry daemon failures
  -h, --help            Show this help message
  -v, --version         Show version number`);
}

function getVersion() {
  try {
    const pkg = require(PKG_JSON_PATH);
    return typeof pkg?.version === "string" ? pkg.version : "2.0.0";
  } catch {
    return "2.0.0";
  }
}

function resolveElectronBinary() {
  try {
    const electronBinary = require("electron");
    return typeof electronBinary === "string" && electronBinary.length > 0
      ? electronBinary
      : null;
  } catch {
    return null;
  }
}

async function readLogTail(logPath, maxLines = 15) {
  try {
    const raw = await readFile(logPath, "utf8");
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);
    return lines.slice(-maxLines).join("\n");
  } catch {
    return "";
  }
}

async function spawnDaemon(extraArgs = [], { foreground = false, supervised = false } = {}) {
  const electronBinary = resolveElectronBinary();
  if (!electronBinary) {
    throw new Error("Could not locate Electron binary.");
  }

  const sandboxStatus = await detectLinuxSandboxStatus(electronBinary);
  const forceSandbox = process.env.TUX_SELECT_FORCE_SANDBOX === "1";
  const electronArgs = [];
  if (sandboxStatus.needsNoSandboxFallback && !forceSandbox) {
    electronArgs.push("--no-sandbox");
  }
  const ozoneArg = kdeOzoneArgument(process.platform, process.env);
  if (ozoneArg) electronArgs.push(ozoneArg);
  electronArgs.push(MAIN_ENTRY, ...extraArgs);

  if (foreground) {
    const child = spawn(electronBinary, electronArgs, {
      stdio: "inherit",
      shell: false,
    });
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code && code !== 0) {
          process.exitCode = code;
        } else if (signal) {
          process.exitCode = 1;
        }
        resolve();
      });
    });
    return;
  }

  const logPath = resolveDaemonLogPath();
  let logFd = null;
  try {
    await mkdir(path.dirname(logPath), { recursive: true });
    logFd = fs.openSync(logPath, "w", 0o600);
  } catch {
    logFd = null;
  }

  if (supervised) {
    try {
      process.exitCode = await superviseDaemon(electronBinary, electronArgs, logFd);
    } finally {
      if (logFd !== null) fs.closeSync(logFd);
    }
    return;
  }

  const child = spawn(electronBinary, electronArgs, {
    detached: true,
    windowsHide: true,
    stdio: logFd !== null ? ["ignore", logFd, logFd] : "ignore",
    shell: false,
  });

  let exitedEarly = null;
  let spawnError = null;
  child.once("error", (err) => {
    spawnError = err;
  });
  child.once("exit", (code, signal) => {
    exitedEarly = { code, signal };
  });

  // Poll IPC socket briefly so immediate startup crashes (e.g. AppArmor/sandbox)
  // are surfaced clearly instead of silently returning 0.
  const socketPath = getSocketPath();
  const deadline = Date.now() + 2500;
  try {
    while (Date.now() < deadline) {
      if (spawnError || exitedEarly) {
        break;
      }
      const alive = await sendIpcCommand(socketPath, "ping", 150);
      if (alive) {
        child.unref();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  } finally {
    if (logFd !== null) {
      try {
        fs.closeSync(logFd);
      } catch {
        // ignore
      }
    }
  }

  if (spawnError) {
    throw new Error(`Failed to start daemon: ${spawnError.message}`);
  }

  if (exitedEarly) {
    const tail = await readLogTail(logPath);
    const reason = exitedEarly.signal
      ? `signal ${exitedEarly.signal}`
      : `exit code ${exitedEarly.code ?? 1}`;
    console.error(`[tux-select] Daemon exited unexpectedly (${reason}).`);
    if (tail) {
      console.error(`\n--- ${logPath} ---\n${tail}\n`);
    }
    if (
      tail.includes("chrome-sandbox") ||
      tail.includes("setuid_sandbox_host") ||
      exitedEarly.signal === "SIGTRAP"
    ) {
      console.error(
        "[tux-select] Hint: Ubuntu AppArmor may be blocking Chromium user namespaces. Run `tux-select doctor` or try `tux-select start --foreground`.",
      );
    }
    process.exitCode = 1;
    return;
  }

  // Child is still alive after startup grace window (e.g. cold Electron launch).
  child.unref();
}

async function main() {
  const args = process.argv.slice(2);
  const foreground = args.includes("--foreground");
  const supervised = process.platform === "linux" && args.includes("--supervised");
  const positional = args.filter((a) => a !== "--foreground" && a !== "--supervised");
  const cmd = positional[0] ?? "start";

  if (cmd === "-h" || cmd === "--help" || cmd === "help") {
    printHelp();
    return;
  }

  if (cmd === "-v" || cmd === "--version" || cmd === "version") {
    console.log(getVersion());
    return;
  }

  if (cmd === "doctor") {
    const { formatted } = await runDoctor({
      version: getVersion(),
      cliPath: __filename,
      electronBinaryPath: resolveElectronBinary(),
    });
    process.stdout.write(formatted);
    return;
  }

  if (cmd === "autostart") {
    const sub = positional[1];
    if (sub !== "enable" && sub !== "disable") {
      console.error("Usage: tux-select autostart <enable|disable>");
      process.exitCode = 1;
      return;
    }
    const desired = sub === "enable";
    const enabled = await setAutostart(desired, __filename, {
      iconPath: APP_ICON_PATH,
      electronBinary: resolveElectronBinary(),
      mainEntry: MAIN_ENTRY,
    });
    await new ConfigStore().save({ autostart: enabled });
    console.log(enabled ? "Autostart enabled." : "Autostart disabled.");
    return;
  }

  const socketPath = getSocketPath();

  if (cmd === "start") {
    const alive = await sendIpcCommand(socketPath, "ping");
    if (alive) {
      return;
    }
    await spawnDaemon([], { foreground, supervised });
    return;
  }

  if (cmd === "trigger") {
    const sent = await sendIpcCommand(socketPath, "trigger");
    if (!sent) {
      await spawnDaemon(["--trigger-on-ready"], { foreground });
    }
    return;
  }

  if (cmd === "settings") {
    const sent = await sendIpcCommand(socketPath, "settings");
    if (!sent) {
      await spawnDaemon(["--open-settings"], { foreground });
    }
    return;
  }

  console.error(`Unknown command: ${cmd}\n`);
  printHelp();
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(
    `[tux-select] ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
