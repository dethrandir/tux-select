import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

export function kdeOzoneArgument(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (platform !== "linux") return;

  const override = env.TUX_SELECT_OZONE_PLATFORM;
  if (override === "wayland" || override === "x11") {
    return `--ozone-platform=${override}`;
  }

  const desktops = env.XDG_CURRENT_DESKTOP?.toLowerCase().split(":");
  if (
    env.XDG_SESSION_TYPE === "wayland" && desktops?.includes("kde") &&
    env.DISPLAY?.trim()
  ) {
    // Keep the Wayland session and its portals. Route Electron windows via XWayland.
    return "--ozone-platform=x11";
  }
}

export async function superviseDaemon(
  executable: string,
  args: readonly string[],
  logFd: number | null,
  retryDelayMs = 2_000,
): Promise<number> {
  const writeLog = (line: string) => {
    process.stderr.write(line);
    if (logFd !== null) {
      try {
        writeSync(logFd, line);
      } catch {
        // Keep supervision alive if the log filesystem stops accepting writes.
      }
    }
  };

  let consecutiveFailures = 0;
  while (true) {
    const startedAt = performance.now();
    const child = spawn(executable, args, {
      stdio: ["ignore", logFd ?? "inherit", "pipe"],
    });
    let lostWayland = false;
    const stderr = createInterface({ input: child.stderr! });
    stderr.on("line", (line) => {
      // Electron can report a fatal display disconnect and then exit with code 0.
      lostWayland ||= /Fatal Wayland (?:communication|protocol) error/.test(line);
      writeLog(`${line}\n`);
    });
    const exit = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    if (
      (exit.code === 0 && !lostWayland) || exit.signal === "SIGTERM" ||
      exit.signal === "SIGINT"
    ) {
      return 0;
    }

    if (performance.now() - startedAt >= 60_000) consecutiveFailures = 0;
    consecutiveFailures += 1;
    if (consecutiveFailures >= 5) {
      writeLog("[tux-select] Daemon stopped after five consecutive failures.\n");
      return exit.code || 1;
    }
    writeLog("[tux-select] Daemon exited unexpectedly, restarting.\n");
    await delay(retryDelayMs);
  }
}
