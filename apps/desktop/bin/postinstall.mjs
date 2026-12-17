#!/usr/bin/env node

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const isGlobalInstall = process.env.npm_config_global === "true";
const isSupportedOs =
  process.platform === "linux" || process.platform === "win32";
const isCi = Boolean(process.env.CI);

if (!isSupportedOs || !isGlobalInstall || isCi) {
  process.exit(0);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, "..");
const CLI_BIN_PATH = path.join(__dirname, "tux-select.mjs");
const MAIN_ENTRY = path.join(DESKTOP_DIR, "dist", "main.js");
const APP_ICON_PATH = path.join(DESKTOP_DIR, "assets", "icon.png");

const require = createRequire(import.meta.url);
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

try {
  const { ensureDesktopEntry, setAutostart } = await import(
    "../dist/cli-runtime.js"
  );
  if (process.platform === "linux") {
    await ensureDesktopEntry(CLI_BIN_PATH, { iconPath: APP_ICON_PATH });
    await setAutostart(true, CLI_BIN_PATH, { iconPath: APP_ICON_PATH });
    console.log(
      "[tux-select] Registered desktop entry and enabled XDG autostart on login.",
    );
  } else if (process.platform === "win32") {
    await setAutostart(true, CLI_BIN_PATH, {
      electronBinary: resolveElectronBinary(),
      mainEntry: MAIN_ENTRY,
    });
    console.log("[tux-select] Enabled Windows autostart on login.");
  }
} catch (error) {
  // Never fail npm install if user config/registry is not writable.
  console.warn(
    `[tux-select] Skipped autostart registration: ${error instanceof Error ? error.message : String(error)}`,
  );
}
