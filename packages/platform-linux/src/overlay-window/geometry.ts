import type { LogicalRect } from "../capture/types.js";

/** Minimum drag extent in logical pixels required on both axes for a valid selection. */
export const MIN_SELECTION_PX = 12;

const DEFAULT_WIDGET_MARGIN_PX = 12;

export interface LogicalPoint {
  x: number;
  y: number;
}

export interface AnchoredWidgetPositionInput {
  anchor: LogicalRect | LogicalPoint;
  widgetSize: { width: number; height: number };
  workArea: LogicalRect;
  margin?: number;
}

function isLogicalRect(
  anchor: LogicalRect | LogicalPoint,
): anchor is LogicalRect {
  return (
    "width" in anchor &&
    "height" in anchor &&
    typeof anchor.width === "number" &&
    typeof anchor.height === "number"
  );
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Returns `true` when `rect` has finite coordinates and meets
 * `MIN_SELECTION_PX` on both width and height.
 */
export function isValidSelection(rect: LogicalRect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width >= MIN_SELECTION_PX &&
    rect.height >= MIN_SELECTION_PX
  );
}

/**
 * Computes the top-left position for an anchored floating widget inside `workArea`.
 * Places the widget to the right of `anchor` by default, flips to the left if right
 * placement overflows the padded `workArea` right edge, and clamps all 4 sides
 * within `workArea` using `margin` padding.
 */
export function computeAnchoredWidgetPosition(
  input: AnchoredWidgetPositionInput,
): LogicalPoint {
  const margin =
    input.margin !== undefined && Number.isFinite(input.margin)
      ? Math.max(0, input.margin)
      : DEFAULT_WIDGET_MARGIN_PX;

  const widgetWidth = Math.max(0, input.widgetSize.width);
  const widgetHeight = Math.max(0, input.widgetSize.height);
  const { workArea } = input;

  const anchorWidth = isLogicalRect(input.anchor)
    ? Math.max(0, input.anchor.width)
    : 0;

  const minX = workArea.x + margin;
  const maxX = workArea.x + workArea.width - margin - widgetWidth;
  const rightCandidateX = input.anchor.x + anchorWidth + margin;
  const leftCandidateX = input.anchor.x - margin - widgetWidth;

  const rawX =
    rightCandidateX + widgetWidth <= workArea.x + workArea.width - margin
      ? rightCandidateX
      : leftCandidateX;

  const x =
    maxX >= minX
      ? clamp(rawX, minX, maxX)
      : clamp(
          rawX,
          workArea.x,
          Math.max(workArea.x, workArea.x + workArea.width - widgetWidth),
        );

  const minY = workArea.y + margin;
  const maxY = workArea.y + workArea.height - margin - widgetHeight;
  const y =
    maxY >= minY
      ? clamp(input.anchor.y, minY, maxY)
      : clamp(
          input.anchor.y,
          workArea.y,
          Math.max(workArea.y, workArea.y + workArea.height - widgetHeight),
        );

  return {
    x: normalizeZero(x),
    y: normalizeZero(y),
  };
}
