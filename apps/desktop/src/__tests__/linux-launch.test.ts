import { afterEach, describe, expect, it, vi } from "vitest";
import { kdeOzoneArgument, superviseDaemon } from "../linux-launch.js";

const kdeWayland = {
  XDG_SESSION_TYPE: "wayland",
  XDG_CURRENT_DESKTOP: "KDE",
  DISPLAY: ":0",
};

afterEach(() => vi.restoreAllMocks());

describe("KDE Wayland launch", () => {
  it("uses XWayland where available and allows a native Wayland override", () => {
    expect(kdeOzoneArgument("linux", kdeWayland)).toBe("--ozone-platform=x11");
    expect(kdeOzoneArgument("linux", {
      ...kdeWayland,
      TUX_SELECT_OZONE_PLATFORM: "wayland",
    })).toBe("--ozone-platform=wayland");
    expect(kdeOzoneArgument("linux", { ...kdeWayland, DISPLAY: "" }))
      .toBeUndefined();
    expect(kdeOzoneArgument("linux", {
      ...kdeWayland,
      XDG_CURRENT_DESKTOP: "GNOME",
    })).toBeUndefined();
    expect(kdeOzoneArgument("win32", kdeWayland)).toBeUndefined();
  });
});

describe("login daemon supervision", () => {
  it("restarts after a Wayland disconnect reported with a successful exit code", async () => {
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const child = [
      "-e",
      "process.stderr.write('Fatal Wayland communication error: Connection reset by peer\\n')",
    ];
    expect(await superviseDaemon(process.execPath, child, null, 0)).toBe(1);
    expect(log.mock.calls.filter(([line]) => String(line).includes("restarting"))).toHaveLength(4);
  });

  it("honors a clean quit without restarting", async () => {
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(await superviseDaemon(process.execPath, ["-e", ""], null, 0)).toBe(0);
    expect(log).not.toHaveBeenCalled();
  });
});
