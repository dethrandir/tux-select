import type { LogicalRect } from "../capture/types.js";

/** Minimal Electron `BrowserWindow.setShape` surface required by `ShapeSyncController`. */
export interface ShapeTarget {
  setShape(rects: LogicalRect[]): void;
  getFullSurface?(): LogicalRect;
}

function roundInt(value: number): number {
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

function roundRect(rect: LogicalRect): LogicalRect {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    throw new RangeError("Shape rect coordinates must be finite numbers");
  }

  return {
    x: roundInt(rect.x),
    y: roundInt(rect.y),
    width: Math.max(0, roundInt(rect.width)),
    height: Math.max(0, roundInt(rect.height)),
  };
}

function rectsEqual(a: readonly LogicalRect[] | null, b: readonly LogicalRect[]): boolean {
  if (a === null || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    const ra = a[i]!;
    const rb = b[i]!;
    if (
      ra.x !== rb.x ||
      ra.y !== rb.y ||
      ra.width !== rb.width ||
      ra.height !== rb.height
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Synchronizes an overlay window's input/shape region while rounding to integer
 * coordinates and deduplicating identical shape lists to avoid Wayland Mutter
 * `wl_surface` commit churn.
 */
export class ShapeSyncController {
  private readonly target: ShapeTarget;
  private lastRects: LogicalRect[] | null = null;

  constructor(target: ShapeTarget) {
    this.target = target;
  }

  /** Applies the rounded widget rect as the active input region `[roundedRect]`. */
  applyWidgetRect(rect: LogicalRect): void {
    this.commitShape([roundRect(rect)]);
  }

  /** Resets the shape to the full surface while dragging on the overlay. */
  beginDrag(): void {
    this.resetFullSurface();
  }

  /** Restores the shape to `[roundedRect]` when a drag completes. */
  endDrag(rect: LogicalRect): void {
    this.applyWidgetRect(rect);
  }

  /** Resets the shape to the full surface, using explicit bounds if required. */
  resetFullSurface(): void {
    const bounds = this.target.getFullSurface?.();
    this.commitShape(bounds ? [roundRect(bounds)] : []);
  }

  private commitShape(nextRects: LogicalRect[]): void {
    if (rectsEqual(this.lastRects, nextRects)) {
      return;
    }

    const payload = nextRects.map((rect) => ({ ...rect }));
    this.target.setShape(payload);
    this.lastRects = nextRects.map((rect) => ({ ...rect }));
  }
}
