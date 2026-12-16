#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigStore } from "../../../packages/core/dist/index.js";
import {
  getSocketPath,
  sendIpcCommand,
  setAutostart,
} from "../../../packages/platform-linux/dist/index.js";
import { runDoctor } from "../dist/doctor.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, "..");
const MAIN_ENTRY = path.join(DESKTOP_DIR, "dist", "main.js");
const PKG_JSON_PATH = path.resolve(DESKTOP_DIR, "../../package.json");

const require = createRequire(import.meta.url);

function printHelp() {
  console.log(`Tux Select — Linux desktop AI overlay powered by OpenCode

Usage:
  tux-select [command]

Commands:
  start                 Start the Tux Select background tray daemon (default)
  trigger               Trigger screen selection overlay (starts daemon if needed)
  settings              Open the Settings window (starts daemon if needed)
  autostart enable      Enable XDG autostart on login
  autostart disable     Disable XDG autostart on login
  doctor                Inspect Linux session, portals, desktop entry, and OpenCode

Options:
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

function spawnDaemon(extraArgs = []) {
  const electronBinary = require("electron");
  if (typeof electronBinary !== "string" || electronBinary.length === 0) {
    throw new Error("Could not locate Electron binary.");
  }

  const child = spawn(electronBinary, [MAIN_ENTRY, ...extraArgs], {
    detached: true,
    stdio: "ignore",
    shell: false,
  });
  child.on("error", (err) => {
    console.error(`[tux-select] Failed to start daemon: ${err.message}`);
  });
  child.unref();
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "start";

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
    });
    process.stdout.write(formatted);
    return;
  }

  if (cmd === "autostart") {
    const sub = args[1];
    if (sub !== "enable" && sub !== "disable") {
      console.error("Usage: tux-select autostart <enable|disable>");
      process.exitCode = 1;
      return;
    }
    const desired = sub === "enable";
    const enabled = await setAutostart(desired, __filename);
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
    spawnDaemon();
    return;
  }

  if (cmd === "trigger") {
    const sent = await sendIpcCommand(socketPath, "trigger");
    if (!sent) {
      spawnDaemon(["--trigger-on-ready"]);
    }
    return;
  }

  if (cmd === "settings") {
    const sent = await sendIpcCommand(socketPath, "settings");
    if (!sent) {
      spawnDaemon(["--open-settings"]);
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
