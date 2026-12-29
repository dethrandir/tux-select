import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { LogicalRect } from "../../capture/types.js";
import {
  MIN_SELECTION_PX,
  computeAnchoredWidgetPosition,
  isValidSelection,
} from "../geometry.js";
import { ShapeSyncController } from "../shape-sync.js";

describe("overlay-window geometry", () => {
  it("keeps geometry.ts 100% browser-safe with zero node:* imports", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = await readFile(resolve(here, "../geometry.ts"), "utf8");
    expect(source).not.toMatch(/["']node:/);
  });

  it("defines MIN_SELECTION_PX = 12 and rejects drags smaller than 12px in either axis", () => {
    expect(MIN_SELECTION_PX).toBe(12);

    expect(isValidSelection({ x: 10, y: 20, width: 11, height: 50 })).toBe(
      false,
    );
    expect(isValidSelection({ x: 10, y: 20, width: 50, height: 11 })).toBe(
      false,
    );
    expect(isValidSelection({ x: 10, y: 20, width: 11.99, height: 12 })).toBe(
      false,
    );
    expect(isValidSelection({ x: 0, y: 0, width: 0, height: 0 })).toBe(false);
    expect(isValidSelection({ x: 0, y: 0, width: -24, height: 40 })).toBe(
      false,
    );
    expect(
      isValidSelection({ x: 0, y: 0, width: Number.NaN, height: 40 }),
    ).toBe(false);

    expect(isValidSelection({ x: 10, y: 20, width: 12, height: 12 })).toBe(
      true,
    );
    expect(isValidSelection({ x: 0, y: 0, width: 320, height: 180 })).toBe(
      true,
    );
  });

  it("places anchored widget to the right of selection by default", () => {
    const workArea: LogicalRect = { x: 0, y: 0, width: 1920, height: 1080 };
    const widgetSize = { width: 360, height: 240 };

    const pos = computeAnchoredWidgetPosition({
      anchor: { x: 200, y: 150, width: 300, height: 200 },
      widgetSize,
      workArea,
    });

    expect(pos).toEqual({ x: 512, y: 150 });
  });

  it("flips widget left when right placement overflows workArea right edge", () => {
    const workArea: LogicalRect = { x: 0, y: 0, width: 1920, height: 1080 };
    const widgetSize = { width: 360, height: 240 };

    const pos = computeAnchoredWidgetPosition({
      anchor: { x: 1500, y: 200, width: 250, height: 180 },
      widgetSize,
      workArea,
      margin: 12,
    });

    // Right would be 1500 + 250 + 12 = 1762 (1762 + 360 = 2122 > 1920 - 12).
    // Flipped left: 1500 - 12 - 360 = 1128.
    expect(pos).toEqual({ x: 1128, y: 200 });
  });

  it("clamps widget cleanly inside workArea with padding on all 4 sides", () => {
    const workArea: LogicalRect = { x: 60, y: 32, width: 1860, height: 1048 };
    const widgetSize = { width: 360, height: 240 };
    const margin = 16;

    // Bottom-right corner: flips left and clamps vertically inside bottom padding.
    const bottomRight = computeAnchoredWidgetPosition({
      anchor: { x: 1700, y: 980, width: 180, height: 90 },
      widgetSize,
      workArea,
      margin,
    });
    expect(bottomRight).toEqual({
      x: 1700 - margin - widgetSize.width,
      y: workArea.y + workArea.height - margin - widgetSize.height,
    });
    expect(bottomRight.x).toBeGreaterThanOrEqual(workArea.x + margin);
    expect(bottomRight.x + widgetSize.width).toBeLessThanOrEqual(
      workArea.x + workArea.width - margin,
    );
    expect(bottomRight.y).toBeGreaterThanOrEqual(workArea.y + margin);
    expect(bottomRight.y + widgetSize.height).toBeLessThanOrEqual(
      workArea.y + workArea.height - margin,
    );

    // Top-left overflow & wide selection: clamped on left and top with padding.
    const topLeftWide = computeAnchoredWidgetPosition({
      anchor: { x: 10, y: 5, width: 1880, height: 80 },
      widgetSize,
      workArea,
      margin,
    });
    expect(topLeftWide).toEqual({
      x: workArea.x + margin,
      y: workArea.y + margin,
    });
  });

  it("supports point anchors and explicit zero margin", () => {
    const workArea: LogicalRect = { x: 0, y: 0, width: 1000, height: 800 };
    const widgetSize = { width: 300, height: 200 };

    expect(
      computeAnchoredWidgetPosition({
        anchor: { x: 100, y: 120 },
        widgetSize,
        workArea,
        margin: 0,
      }),
    ).toEqual({ x: 100, y: 120 });

    expect(
      computeAnchoredWidgetPosition({
        anchor: { x: 900, y: 700 },
        widgetSize,
        workArea,
        margin: 10,
      }),
    ).toEqual({ x: 590, y: 590 });
  });
});

describe("ShapeSyncController", () => {
  it("rounds coordinates to integers and deduplicates identical rounded rects", () => {
    const setShape = vi.fn<(rects: LogicalRect[]) => void>();
    const controller = new ShapeSyncController({ setShape });

    controller.applyWidgetRect({
      x: 100.4,
      y: 200.6,
      width: 359.7,
      height: 240.2,
    });
    expect(setShape).toHaveBeenCalledTimes(1);
    expect(setShape).toHaveBeenLastCalledWith([
      { x: 100, y: 201, width: 360, height: 240 },
    ]);

    // Different float inputs rounding to the exact same integers must NOT commit again.
    controller.applyWidgetRect({
      x: 99.6,
      y: 201.4,
      width: 360.3,
      height: 239.8,
    });
    expect(setShape).toHaveBeenCalledTimes(1);

    // Distinct rounded rect commits.
    controller.applyWidgetRect({
      x: 101,
      y: 201,
      width: 360,
      height: 240,
    });
    expect(setShape).toHaveBeenCalledTimes(2);
    expect(setShape).toHaveBeenLastCalledWith([
      { x: 101, y: 201, width: 360, height: 240 },
    ]);
  });

  it("resets to [] on beginDrag/resetFullSurface and restores [roundedRect] on endDrag", () => {
    const setShape = vi.fn<(rects: LogicalRect[]) => void>();
    const controller = new ShapeSyncController({ setShape });

    controller.applyWidgetRect({ x: 50, y: 60, width: 300, height: 200 });
    expect(setShape).toHaveBeenCalledTimes(1);

    controller.beginDrag();
    expect(setShape).toHaveBeenCalledTimes(2);
    expect(setShape).toHaveBeenLastCalledWith([]);

    // Repeated beginDrag or resetFullSurface while already [] is suppressed.
    controller.beginDrag();
    controller.resetFullSurface();
    expect(setShape).toHaveBeenCalledTimes(2);

    // Restoring even the previously active rect after beginDrag commits [roundedRect].
    controller.endDrag({ x: 50.2, y: 59.8, width: 300.1, height: 199.9 });
    expect(setShape).toHaveBeenCalledTimes(3);
    expect(setShape).toHaveBeenLastCalledWith([
      { x: 50, y: 60, width: 300, height: 200 },
    ]);

    // resetFullSurface after a widget rect restores [].
    controller.resetFullSurface();
    expect(setShape).toHaveBeenCalledTimes(4);
    expect(setShape).toHaveBeenLastCalledWith([]);
  });

  it("rejects non-finite rect coordinates", () => {
    const setShape = vi.fn<(rects: LogicalRect[]) => void>();
    const controller = new ShapeSyncController({ setShape });

    expect(() =>
      controller.applyWidgetRect({
        x: Number.NaN,
        y: 0,
        width: 100,
        height: 100,
      }),
    ).toThrow(RangeError);
    expect(setShape).not.toHaveBeenCalled();
  });

  it("uses the current explicit full-window rectangle for X11 shape resets", () => {
    const setShape = vi.fn<(rects: LogicalRect[]) => void>();
    let width = 1920;
    const controller = new ShapeSyncController({
      setShape,
      getFullSurface: () => ({ x: 0, y: 0, width, height: 1080 }),
    });

    controller.resetFullSurface();
    controller.resetFullSurface();
    expect(setShape).toHaveBeenCalledExactlyOnceWith([
      { x: 0, y: 0, width: 1920, height: 1080 },
    ]);

    controller.applyWidgetRect({ x: 30, y: 20, width: 300, height: 200 });
    controller.beginDrag();
    expect(setShape).toHaveBeenLastCalledWith([
      { x: 0, y: 0, width: 1920, height: 1080 },
    ]);

    width = 2560;
    controller.resetFullSurface();
    expect(setShape).toHaveBeenLastCalledWith([
      { x: 0, y: 0, width: 2560, height: 1080 },
    ]);
  });
});
