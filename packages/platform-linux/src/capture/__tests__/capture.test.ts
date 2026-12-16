import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LinuxEnvironment } from "../../env/detect.js";
import {
  cropLogicalRegion,
  parsePngDimensions,
  scaleAndClampCropRect,
} from "../crop.js";
import {
  captureViaScreenshotPortal,
  createScreenCaptureProvider,
  parsePortalResponseLine,
  type ExecFileLike,
} from "../provider.js";
import { CaptureError, type CaptureDeps } from "../types.js";

function createFakePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32, 0);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR chunk length (13) and type ("IHDR")
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  // Width and height at bytes 16..24
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

const WAYLAND_WITH_SCREENSHOT: LinuxEnvironment = {
  sessionType: "wayland",
  desktop: "kde",
  portals: {
    globalShortcuts: true,
    screenCast: true,
    screenshot: true,
  },
};

const WAYLAND_NO_SCREENSHOT: LinuxEnvironment = {
  sessionType: "wayland",
  desktop: "hyprland",
  portals: {
    globalShortcuts: false,
    screenCast: true,
    screenshot: false,
  },
};

const X11_ENV: LinuxEnvironment = {
  sessionType: "x11",
  desktop: "xfce",
  portals: {
    globalShortcuts: false,
    screenCast: false,
    screenshot: true,
  },
};

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("scaleAndClampCropRect & PNG helpers (Review Focus #1)", () => {
  it("scales logical rect by scaleFactor 2 when strictly in bounds", () => {
    const result = scaleAndClampCropRect(
      { x: 100, y: 50, width: 200, height: 150 },
      3840,
      2160,
      2,
    );

    expect(result).toEqual({
      x: 200,
      y: 100,
      width: 400,
      height: 300,
    });
  });

  it("clamps out-of-bounds right and bottom edges inside [0, frameWidth] x [0, frameHeight]", () => {
    const result = scaleAndClampCropRect(
      { x: 1800, y: 1000, width: 300, height: 200 },
      3840,
      2160,
      2,
    );

    expect(result).toEqual({
      x: 3600,
      y: 2000,
      width: 240,
      height: 160,
    });
    expect(result.x + result.width).toBeLessThanOrEqual(3840);
    expect(result.y + result.height).toBeLessThanOrEqual(2160);
  });

  it("clamps negative origin and completely out-of-bounds rects to minimum 1x1 inside frame", () => {
    const negOrigin = scaleAndClampCropRect(
      { x: -10, y: -5, width: 50, height: 30 },
      1920,
      1080,
      2,
    );
    expect(negOrigin).toEqual({ x: 0, y: 0, width: 80, height: 50 });

    const farRightBottom = scaleAndClampCropRect(
      { x: 2000, y: 1200, width: 40, height: 40 },
      3840,
      2160,
      2,
    );
    expect(farRightBottom).toEqual({
      x: 3839,
      y: 2159,
      width: 1,
      height: 1,
    });

    const zeroSized = scaleAndClampCropRect(
      { x: 10, y: 20, width: 0, height: 0 },
      1920,
      1080,
      1,
    );
    expect(zeroSized).toEqual({ x: 10, y: 20, width: 1, height: 1 });
  });

  it("parses PNG IHDR width and height from bytes 16..24", () => {
    const png = createFakePng(2560, 1440);
    expect(parsePngDimensions(png)).toEqual({ width: 2560, height: 1440 });

    expect(() => parsePngDimensions(Buffer.from("not-a-png"))).toThrow(
      CaptureError,
    );
    expect(() => parsePngDimensions(createFakePng(0, 100))).toThrow(
      CaptureError,
    );
  });

  it("delegates scaled physical rect to injected ImageCropper without importing electron", () => {
    const png = createFakePng(3840, 2160);
    const croppedPng = createFakePng(240, 160);
    const cropper = vi.fn().mockReturnValue(croppedPng);

    const result = cropLogicalRegion(
      { pngBuffer: png, width: 3840, height: 2160, scaleFactor: 2 },
      { x: 1800, y: 1000, width: 300, height: 200 },
      cropper,
    );

    expect(cropper).toHaveBeenCalledTimes(1);
    expect(cropper).toHaveBeenCalledWith(png, {
      x: 3600,
      y: 2000,
      width: 240,
      height: 160,
    });
    expect(result.pngBuffer).toBe(croppedPng);
    expect(result.physicalRect).toEqual({
      x: 3600,
      y: 2000,
      width: 240,
      height: 160,
    });
  });
});

describe("parsePortalResponseLine", () => {
  it("parses gdbus Request.Response signal lines cleanly", () => {
    const okLine =
      "/org/freedesktop/portal/desktop/request/1_168/tux_select_abc: org.freedesktop.portal.Request.Response (uint32 0, {'uri': <'file:///tmp/shot%201.png'>})";
    expect(parsePortalResponseLine(okLine)).toEqual({
      objectPath: "/org/freedesktop/portal/desktop/request/1_168/tux_select_abc",
      code: 0,
      uri: "file:///tmp/shot%201.png",
    });

    const cancelLine =
      "/org/freedesktop/portal/desktop/request/1_168/tux_select_abc: org.freedesktop.portal.Request.Response (uint32 1, @a{sv} {})";
    expect(parsePortalResponseLine(cancelLine)).toEqual({
      objectPath: "/org/freedesktop/portal/desktop/request/1_168/tux_select_abc",
      code: 1,
      uri: undefined,
    });
  });
});

describe("captureViaScreenshotPortal", () => {
  function createFakeExecFile(scenario: {
    tempPngPath?: string;
    responseCode: number;
    uri?: string;
    onInvoke?: (
      cmd: string,
      args: readonly string[],
      options: { shell?: unknown; timeout?: unknown },
    ) => void;
  }): ExecFileLike {
    class FakeChild extends EventEmitter {
      stdout = new EventEmitter();
      stderr = new EventEmitter();
      killed = false;
      kill = vi.fn(() => {
        this.killed = true;
        return true;
      });
    }

    let monitorChild: FakeChild | null = null;

    return ((
      cmd: string,
      args: readonly string[],
      options: { shell?: unknown; timeout?: unknown },
      callback?: (
        error: Error | null,
        stdout: string,
        stderr: string,
      ) => void,
    ) => {
      scenario.onInvoke?.(cmd, args, options);

      if (args[0] === "monitor") {
        monitorChild = new FakeChild();
        queueMicrotask(() => {
          monitorChild?.stdout.emit(
            "data",
            Buffer.from(
              "Monitoring signals from all objects owned by org.freedesktop.portal.Desktop\n",
            ),
          );
        });
        return monitorChild as never;
      }

      const callChild = new FakeChild();
      const optionsArg = args.find((arg) => arg.includes("handle_token")) ?? "";
      const tokenMatch = /'handle_token':\s*<'([^']+)'>/.exec(optionsArg);
      const token = tokenMatch?.[1] ?? "tux_select_test";
      const requestPath = `/org/freedesktop/portal/desktop/request/1_99/${token}`;

      queueMicrotask(() => {
        callback?.(null, `(objectpath '${requestPath}',)\n`, "");
        const uriPart = scenario.uri ? `'uri': <'${scenario.uri}'>` : "";
        const signalLine = `${requestPath}: org.freedesktop.portal.Request.Response (uint32 ${scenario.responseCode}, {${uriPart}})\n`;
        monitorChild?.stdout.emit("data", Buffer.from(signalLine));
      });

      return callChild as never;
    }) as unknown as ExecFileLike;
  }

  it("calls gdbus via execFile without shell:true, reads file:// PNG, and unlinks temp file in finally", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tux-capture-test-"));
    tempDirs.push(dir);
    const shotPath = path.join(dir, "portal-shot.png");
    const fakePng = createFakePng(3840, 2160);
    await writeFile(shotPath, fakePng);

    const calls: Array<{
      cmd: string;
      args: readonly string[];
      shell: unknown;
      timeout: unknown;
    }> = [];

    const execFileMock = createFakeExecFile({
      tempPngPath: shotPath,
      responseCode: 0,
      uri: pathToFileURL(shotPath).href,
      onInvoke: (cmd, args, options) => {
        calls.push({
          cmd,
          args,
          shell: options.shell,
          timeout: options.timeout,
        });
      },
    });

    const result = await captureViaScreenshotPortal({
      timeoutMs: 2500,
      execFileImpl: execFileMock,
    });

    expect(result.pngBuffer.equals(fakePng)).toBe(true);
    expect(result.width).toBe(3840);
    expect(result.height).toBe(2160);
    expect(existsSync(shotPath)).toBe(false);

    expect(calls.length).toBe(2);
    for (const call of calls) {
      expect(call.cmd).toBe("gdbus");
      expect(call.shell).not.toBe(true);
      expect(call.timeout).toBe(2500);
    }
    const gdbusCall = calls.find((c) => c.args[0] === "call");
    expect(gdbusCall?.args).toContain("org.freedesktop.portal.Screenshot.Screenshot");
    expect(
      gdbusCall?.args.some((arg) => arg.includes("'interactive': <false>")),
    ).toBe(true);
  });

  it("unlinks temp file in finally even when portal file contains invalid PNG bytes", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tux-capture-bad-"));
    tempDirs.push(dir);
    const badPath = path.join(dir, "corrupt.png");
    await writeFile(badPath, Buffer.from("corrupt-bytes"));

    const execFileMock = createFakeExecFile({
      tempPngPath: badPath,
      responseCode: 0,
      uri: pathToFileURL(badPath).href,
    });

    await expect(
      captureViaScreenshotPortal({
        timeoutMs: 2000,
        execFileImpl: execFileMock,
      }),
    ).rejects.toMatchObject({ name: "CaptureError", code: "failed" });

    expect(existsSync(badPath)).toBe(false);
  });

  it("throws CaptureError('permission_denied') when portal response is 1 (cancelled)", async () => {
    const execFileMock = createFakeExecFile({
      responseCode: 1,
    });

    await expect(
      captureViaScreenshotPortal({
        timeoutMs: 2000,
        execFileImpl: execFileMock,
      }),
    ).rejects.toMatchObject({ name: "CaptureError", code: "permission_denied" });
  });

  it("enforces timeout and kills gdbus monitor when portal does not respond", async () => {
    class HangingChild extends EventEmitter {
      stdout = new EventEmitter();
      stderr = new EventEmitter();
      killed = false;
      kill = vi.fn(() => {
        this.killed = true;
        return true;
      });
    }

    const monitor = new HangingChild();
    const execFileHanging = ((
      _cmd: string,
      args: readonly string[],
      _options: unknown,
      callback?: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (args[0] === "monitor") {
        queueMicrotask(() => {
          monitor.stdout.emit(
            "data",
            Buffer.from("Monitoring signals from all objects\n"),
          );
        });
        return monitor as never;
      }
      queueMicrotask(() => {
        callback?.(
          null,
          "(objectpath '/org/freedesktop/portal/desktop/request/1_99/tux_select_hang',)\n",
          "",
        );
      });
      return new HangingChild() as never;
    }) as unknown as ExecFileLike;

    await expect(
      captureViaScreenshotPortal({
        timeoutMs: 30,
        execFileImpl: execFileHanging,
      }),
    ).rejects.toMatchObject({ name: "CaptureError", code: "failed" });

    expect(monitor.kill).toHaveBeenCalledWith("SIGTERM");
  });
});

describe("createScreenCaptureProvider", () => {
  it("Wayland tries silent Screenshot portal first and skips electronCapture on success", async () => {
    const portalPng = createFakePng(3840, 2160);
    const portalScreenshot = vi.fn().mockResolvedValue({
      pngBuffer: portalPng,
      width: 3840,
      height: 2160,
    });
    const electronCapture = vi.fn();

    const provider = createScreenCaptureProvider({
      environment: WAYLAND_WITH_SCREENSHOT,
      portalScreenshot,
      electronCapture,
    });

    const frame = await provider.captureActiveMonitor({ scaleFactor: 2 });

    expect(portalScreenshot).toHaveBeenCalledTimes(1);
    expect(electronCapture).not.toHaveBeenCalled();
    expect(frame).toEqual({
      pngBuffer: portalPng,
      width: 3840,
      height: 2160,
      scaleFactor: 2,
    });
  });

  it("Wayland falls back to on-demand electronCapture if silent Screenshot portal declines", async () => {
    const fallbackPng = createFakePng(2560, 1440);
    const portalScreenshot = vi
      .fn()
      .mockRejectedValue(
        new CaptureError("permission_denied", "Silent screenshot denied"),
      );
    const electronCapture = vi.fn().mockResolvedValue({
      pngBuffer: fallbackPng,
      newRestoreToken: "tok-new-1",
    });

    const provider = createScreenCaptureProvider({
      environment: WAYLAND_WITH_SCREENSHOT,
      portalScreenshot,
      electronCapture,
    });

    const frame = await provider.captureActiveMonitor({
      scaleFactor: 1.5,
      restoreToken: "tok-valid",
    });

    expect(portalScreenshot).toHaveBeenCalledTimes(1);
    expect(electronCapture).toHaveBeenCalledTimes(1);
    expect(electronCapture).toHaveBeenCalledWith({
      scaleFactor: 1.5,
      restoreToken: "tok-valid",
    });
    expect(frame).toEqual({
      pngBuffer: fallbackPng,
      width: 2560,
      height: 1440,
      scaleFactor: 1.5,
      newRestoreToken: "tok-new-1",
    });
  });

  it("Review Focus #4: clears stale restore_token when rejected by portal and retries once cleanly without looping", async () => {
    const retryPng = createFakePng(1920, 1080);
    const onClearRestoreToken = vi.fn();
    const electronCapture = vi
      .fn()
      .mockRejectedValueOnce(
        new CaptureError("failed", "Stale restore_token rejected", {
          restoreTokenRejected: true,
        }),
      )
      .mockResolvedValueOnce({
        pngBuffer: retryPng,
        width: 1920,
        height: 1080,
        newRestoreToken: "fresh-token-456",
      });

    const provider = createScreenCaptureProvider({
      environment: WAYLAND_NO_SCREENSHOT,
      electronCapture,
      onClearRestoreToken,
    });

    const frame = await provider.captureActiveMonitor({
      scaleFactor: 1,
      restoreToken: "stale-token-123",
    });

    expect(onClearRestoreToken).toHaveBeenCalledTimes(1);
    expect(electronCapture).toHaveBeenCalledTimes(2);
    expect(electronCapture).toHaveBeenNthCalledWith(1, {
      scaleFactor: 1,
      restoreToken: "stale-token-123",
    });
    expect(electronCapture).toHaveBeenNthCalledWith(2, {
      scaleFactor: 1,
      restoreToken: undefined,
    });
    expect(frame.newRestoreToken).toBe("fresh-token-456");
  });

  it("Review Focus #4: does not loop when retry also rejects or user cancels", async () => {
    const onClearRestoreToken = vi.fn();
    const electronCapture = vi
      .fn()
      .mockRejectedValueOnce(
        new CaptureError("failed", "Stale token rejected", {
          restoreTokenRejected: true,
        }),
      )
      .mockRejectedValueOnce(
        new CaptureError("permission_denied", "User cancelled portal picker"),
      );

    const provider = createScreenCaptureProvider({
      environment: WAYLAND_NO_SCREENSHOT,
      electronCapture,
      onClearRestoreToken,
    });

    await expect(
      provider.captureActiveMonitor({
        scaleFactor: 2,
        restoreToken: "stale-token",
      }),
    ).rejects.toMatchObject({
      name: "CaptureError",
      code: "permission_denied",
    });

    expect(onClearRestoreToken).toHaveBeenCalledTimes(1);
    expect(electronCapture).toHaveBeenCalledTimes(2);

    // Also verify bounded retry even if second attempt sets restoreTokenRejected again
    const electronCaptureLoopGuard = vi.fn().mockRejectedValue(
      new CaptureError("failed", "Rejected", { restoreTokenRejected: true }),
    );
    const guardProvider = createScreenCaptureProvider({
      environment: WAYLAND_NO_SCREENSHOT,
      electronCapture: electronCaptureLoopGuard,
    });

    await expect(
      guardProvider.captureActiveMonitor({
        scaleFactor: 1,
        restoreToken: "stale-token",
      }),
    ).rejects.toMatchObject({ name: "CaptureError", code: "failed" });
    expect(electronCaptureLoopGuard).toHaveBeenCalledTimes(2);
  });

  it("propagates CaptureError('permission_denied') immediately without retrying when user cancels", async () => {
    const onClearRestoreToken = vi.fn();
    const electronCapture = vi
      .fn()
      .mockRejectedValue(
        new CaptureError("permission_denied", "User cancelled"),
      );

    const provider = createScreenCaptureProvider({
      environment: WAYLAND_NO_SCREENSHOT,
      electronCapture,
      onClearRestoreToken,
    });

    await expect(
      provider.captureActiveMonitor({
        scaleFactor: 1,
        restoreToken: "valid-token",
      }),
    ).rejects.toMatchObject({
      name: "CaptureError",
      code: "permission_denied",
    });

    expect(onClearRestoreToken).not.toHaveBeenCalled();
    expect(electronCapture).toHaveBeenCalledTimes(1);
  });

  it("X11 path grabs active monitor directly via electronCapture with zero portal call", async () => {
    const x11Png = createFakePng(1920, 1080);
    const portalScreenshot = vi.fn();
    const electronCapture = vi.fn().mockResolvedValue({
      pngBuffer: x11Png,
    });

    const deps: CaptureDeps = {
      environment: X11_ENV,
      portalScreenshot,
      electronCapture,
    };
    const provider = createScreenCaptureProvider(deps);

    const frame = await provider.captureActiveMonitor({ scaleFactor: 1 });

    expect(portalScreenshot).not.toHaveBeenCalled();
    expect(electronCapture).toHaveBeenCalledTimes(1);
    expect(frame).toEqual({
      pngBuffer: x11Png,
      width: 1920,
      height: 1080,
      scaleFactor: 1,
    });
  });
});
