#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath } from "node:url";

const isGlobalInstall = process.env.npm_config_global === "true";
const isLinux = process.platform === "linux";
const isCi = Boolean(process.env.CI);

if (!isLinux || !isGlobalInstall || isCi) {
  process.exit(0);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, "..");
const CLI_BIN_PATH = path.join(__dirname, "tux-select.mjs");
const APP_ICON_PATH = path.join(DESKTOP_DIR, "assets", "icon.png");

try {
  const { ensureDesktopEntry, setAutostart } = await import(
    "../dist/cli-runtime.js"
  );
  await ensureDesktopEntry(CLI_BIN_PATH, { iconPath: APP_ICON_PATH });
  await setAutostart(true, CLI_BIN_PATH, { iconPath: APP_ICON_PATH });
  console.log(
    "[tux-select] Registered desktop entry and enabled XDG autostart on login.",
  );
} catch (error) {
  // Never fail npm install if $HOME or XDG directories are not writable.
  console.warn(
    `[tux-select] Skipped autostart registration: ${error instanceof Error ? error.message : String(error)}`,
  );
}
