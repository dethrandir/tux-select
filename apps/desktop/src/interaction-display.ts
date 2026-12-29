import { execFile as nodeExecFile } from "node:child_process";
import { promisify } from "node:util";
import type { LogicalPoint } from "@tux-select/platform-linux";

const execFile = promisify(nodeExecFile);

/** XWayland can report a stale pointer while a native Wayland surface has focus. */
export async function getKdeActiveOutputPosition(): Promise<LogicalPoint | null> {
  try {
    const options = { timeout: 750 };
    const [activeOutput, configuration] = await Promise.all([
      execFile("gdbus", [
        "call", "--session", "--dest", "org.kde.KWin", "--object-path", "/KWin",
        "--method", "org.kde.KWin.activeOutputName",
      ], options),
      execFile("kscreen-doctor", ["-j"], options),
    ]);
    const name = /^\('([^']+)',\)$/.exec(activeOutput.stdout.trim())?.[1];
    if (!name) return null;

    const config = JSON.parse(configuration.stdout) as {
      outputs?: Array<{ name: string; enabled: boolean; pos: LogicalPoint }>;
    };
    const position = config.outputs?.find((output) => output.enabled && output.name === name)?.pos;
    return position && Number.isFinite(position.x) && Number.isFinite(position.y) ? position : null;
  } catch {
    return null;
  }
}
