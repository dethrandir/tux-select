import { execFile as nodeExecFile } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { LinuxEnvironment } from "../env/detect.js";

const execFileAsync = promisify(nodeExecFile);

export const FLOATING_WIDGET_WINDOW_TITLE = "Tux Select Floating";
const KWIN_PLUGIN_NAME = "tux-select-keep-above";

export type KeepAboveExecFn = (
  file: string,
  args: readonly string[],
) => Promise<{ stdout: string; stderr: string }>;

export interface WaylandKeepAboveHandle {
  /** Ensures compositor keep-above rules/scripts are active (safe to call repeatedly). */
  ensurePinned(): Promise<void>;
  /** Cleans up any compositor script/temp file on daemon shutdown. */
  dispose(): Promise<void>;
}

export interface WaylandKeepAboveOptions {
  environment: LinuxEnvironment;
  windowTitle?: string;
  env?: NodeJS.ProcessEnv;
  execFile?: KeepAboveExecFn;
  log?: (message: string) => void;
}

/**
 * Generates a KWin 5 & KWin 6 compatible script that marks any window whose
 * caption matches `windowTitle` as `keepAbove`, `skipTaskbar`, and `skipPager`.
 */
export function buildKwinKeepAboveScript(windowTitle: string): string {
  const escaped = JSON.stringify(windowTitle);
  return `
(function () {
  var target = ${escaped};
  function apply(w) {
    if (!w) return;
    if (w.caption === target) {
      w.keepAbove = true;
      w.skipTaskbar = true;
      w.skipPager = true;
    }
  }
  function watch(w) {
    if (!w) return;
    apply(w);
    if (w.captionChanged && typeof w.captionChanged.connect === "function") {
      w.captionChanged.connect(function () { apply(w); });
    }
  }
  var list = typeof workspace.windowList === "function"
    ? workspace.windowList()
    : (typeof workspace.clientList === "function" ? workspace.clientList() : []);
  for (var i = 0; i < list.length; i++) {
    watch(list[i]);
  }
  if (workspace.windowAdded && typeof workspace.windowAdded.connect === "function") {
    workspace.windowAdded.connect(watch);
  } else if (workspace.clientAdded && typeof workspace.clientAdded.connect === "function") {
    workspace.clientAdded.connect(watch);
  }
})();
`.trimStart();
}

function defaultExecFile(
  file: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(file, [...args], { timeout: 3000 });
}

function parseKwinScriptId(stdout: string): number | null {
  const match = /\((-?\d+),?\)/.exec(stdout.trim());
  if (!match) {
    return null;
  }
  const id = Number(match[1]);
  return Number.isInteger(id) && id >= 0 ? id : null;
}

/**
 * Creates a compositor-aware keep-above helper for Wayland sessions, where
 * standard `xdg_toplevel` does not support client-requested `alwaysOnTop`.
 *
 * - KDE Plasma 5/6 (KWin): loads a tiny runtime KWin script via `org.kde.kwin.Scripting`
 *   that sets `keepAbove = true` on windows titled `FLOATING_WIDGET_WINDOW_TITLE`.
 * - Hyprland: invokes `hyprctl dispatch pin` when the floating widget maps.
 * - Sway: invokes `swaymsg floating enable, sticky enable` when the floating widget maps.
 * - X11 / other: no-op (Electron `setAlwaysOnTop` handles X11 natively).
 */
export function createWaylandKeepAboveHelper(
  options: WaylandKeepAboveOptions,
): WaylandKeepAboveHandle {
  const windowTitle = options.windowTitle ?? FLOATING_WIDGET_WINDOW_TITLE;
  const env = options.env ?? process.env;
  const execFile = options.execFile ?? defaultExecFile;
  const log = options.log ?? (() => {});

  if (options.environment.sessionType !== "wayland") {
    return {
      async ensurePinned() {},
      async dispose() {},
    };
  }

  if (options.environment.desktop === "kde") {
    const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || tmpdir();
    const scriptPath = join(runtimeDir, `${KWIN_PLUGIN_NAME}.js`);
    let loaded = false;

    return {
      async ensurePinned(): Promise<void> {
        if (loaded) {
          return;
        }
        try {
          await writeFile(
            scriptPath,
            buildKwinKeepAboveScript(windowTitle),
            { mode: 0o600 },
          );
          // Unload any stale script from an unclean prior exit.
          await execFile("gdbus", [
            "call",
            "--session",
            "--dest",
            "org.kde.KWin",
            "--object-path",
            "/Scripting",
            "--method",
            "org.kde.kwin.Scripting.unloadScript",
            KWIN_PLUGIN_NAME,
          ]).catch(() => {});

          const loadRes = await execFile("gdbus", [
            "call",
            "--session",
            "--dest",
            "org.kde.KWin",
            "--object-path",
            "/Scripting",
            "--method",
            "org.kde.kwin.Scripting.loadScript",
            scriptPath,
            KWIN_PLUGIN_NAME,
          ]);
          const scriptId = parseKwinScriptId(loadRes.stdout);
          if (scriptId === null) {
            throw new Error(
              `Unexpected KWin loadScript output: ${loadRes.stdout.trim()}`,
            );
          }
          await execFile("gdbus", [
            "call",
            "--session",
            "--dest",
            "org.kde.KWin",
            "--object-path",
            `/Scripting/Script${scriptId}`,
            "--method",
            "org.kde.kwin.Script.run",
          ]);
          loaded = true;
          log(
            `[tux-select] Enabled KWin keepAbove script for "${windowTitle}".`,
          );
        } catch (err) {
          log(
            `[tux-select] KWin keepAbove setup skipped: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      },

      async dispose(): Promise<void> {
        loaded = false;
        await execFile("gdbus", [
          "call",
          "--session",
          "--dest",
          "org.kde.KWin",
          "--object-path",
          "/Scripting",
          "--method",
          "org.kde.kwin.Scripting.unloadScript",
          KWIN_PLUGIN_NAME,
        ]).catch(() => {});
        await rm(scriptPath, { force: true }).catch(() => {});
      },
    };
  }

  if (options.environment.desktop === "hyprland") {
    const escapedRegex = windowTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return {
      async ensurePinned(): Promise<void> {
        if (!env.HYPRLAND_INSTANCE_SIGNATURE) {
          return;
        }
        await execFile("hyprctl", [
          "dispatch",
          "pin",
          `title:^(${escapedRegex})$`,
        ]).catch(() => {});
      },
      async dispose() {},
    };
  }

  if (options.environment.desktop === "sway") {
    const escapedRegex = windowTitle.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&");
    return {
      async ensurePinned(): Promise<void> {
        if (!env.SWAYSOCK) {
          return;
        }
        await execFile("swaymsg", [
          `[title="^${escapedRegex}$"] floating enable, sticky enable`,
        ]).catch(() => {});
      },
      async dispose() {},
    };
  }

  return {
    async ensurePinned() {},
    async dispose() {},
  };
}
