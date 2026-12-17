import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinuxEnvironment } from "../../env/detect.js";
import {
  buildKwinKeepAboveScript,
  createWaylandKeepAboveHelper,
  FLOATING_WIDGET_WINDOW_TITLE,
} from "../keep-above.js";

const kdeWayland: LinuxEnvironment = {
  sessionType: "wayland",
  desktop: "kde",
  portals: { globalShortcuts: true, screenCast: true, screenshot: true },
};

const hyprlandWayland: LinuxEnvironment = {
  sessionType: "wayland",
  desktop: "hyprland",
  portals: { globalShortcuts: true, screenCast: true, screenshot: true },
};

describe("createWaylandKeepAboveHelper", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "tux-select-kwin-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("generates a KWin 5/6 script targeting the floating widget caption", () => {
    const src = buildKwinKeepAboveScript(FLOATING_WIDGET_WINDOW_TITLE);
    expect(src).toContain(JSON.stringify(FLOATING_WIDGET_WINDOW_TITLE));
    expect(src).toContain("w.keepAbove = true");
    expect(src).toContain("workspace.windowAdded");
  });

  it("loads, runs, and unloads the KWin keepAbove script on KDE Wayland", async () => {
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const execFile = vi.fn(async (file: string, args: readonly string[]) => {
      calls.push({ file, args });
      if (args.includes("org.kde.kwin.Scripting.loadScript")) {
        return { stdout: "(3,)\n", stderr: "" };
      }
      return { stdout: "()\n", stderr: "" };
    });

    const helper = createWaylandKeepAboveHelper({
      environment: kdeWayland,
      env: { XDG_RUNTIME_DIR: tempDir },
      execFile,
    });

    await helper.ensurePinned();
    // Second call is a no-op once loaded
    await helper.ensurePinned();

    expect(calls.map((c) => c.args[c.args.length - 1])).toEqual([
      "tux-select-keep-above",
      "tux-select-keep-above",
      "org.kde.kwin.Script.run",
    ]);
    expect(calls[2]?.args).toContain("/Scripting/Script3");

    await helper.dispose();
    expect(calls[calls.length - 1]?.args).toContain(
      "org.kde.kwin.Scripting.unloadScript",
    );
  });

  it("pins the floating widget via hyprctl on Hyprland", async () => {
    const execFile = vi.fn(async () => ({ stdout: "ok", stderr: "" }));
    const helper = createWaylandKeepAboveHelper({
      environment: hyprlandWayland,
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig-1" },
      execFile,
    });

    await helper.ensurePinned();
    expect(execFile).toHaveBeenCalledWith("hyprctl", [
      "dispatch",
      "pin",
      "title:^(Tux Select Floating)$",
    ]);
  });
});
