import {
  CaptureError,
  type CaptureFrame,
  type ImageCropper,
  type LogicalRect,
} from "./types.js";

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const MIN_PNG_IHDR_BYTES = 24;

function clampAxis(
  start: number,
  size: number,
  max: number,
  scaleFactor: number,
): { origin: number; extent: number } {
  const rawStart = Math.round(start * scaleFactor);
  const rawEnd = Math.round((start + Math.max(0, size)) * scaleFactor);
  const origin = Math.min(Math.max(0, rawStart), max - 1);
  const end = Math.min(max, Math.max(origin + 1, rawEnd));
  return { origin, extent: end - origin };
}

/**
 * Parses pixel width and height directly from the PNG IHDR header
 * (bytes 16..24 big-endian uint32) without external image dependencies.
 */
export function parsePngDimensions(pngBuffer: Buffer): {
  width: number;
  height: number;
} {
  if (!Buffer.isBuffer(pngBuffer) || pngBuffer.length < MIN_PNG_IHDR_BYTES) {
    throw new CaptureError(
      "failed",
      "Invalid PNG buffer: missing 24-byte IHDR header",
    );
  }

  if (!pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new CaptureError("failed", "Invalid PNG signature");
  }

  if (pngBuffer.toString("ascii", 12, 16) !== "IHDR") {
    throw new CaptureError("failed", "Invalid PNG header: expected IHDR chunk");
  }

  const width = pngBuffer.readUInt32BE(16);
  const height = pngBuffer.readUInt32BE(20);
  if (width < 1 || height < 1) {
    throw new CaptureError(
      "failed",
      `Invalid PNG dimensions: ${width}x${height}`,
    );
  }

  return { width, height };
}

/**
 * Scales a logical selection rectangle by `scaleFactor` and clamps it strictly
 * inside `[0, frameWidth] x [0, frameHeight]` with a minimum size of `1x1`.
 */
export function scaleAndClampCropRect(
  logicalRect: LogicalRect,
  frameWidth: number,
  frameHeight: number,
  scaleFactor: number,
): LogicalRect {
  if (
    !Number.isFinite(frameWidth) ||
    !Number.isFinite(frameHeight) ||
    frameWidth < 1 ||
    frameHeight < 1
  ) {
    throw new RangeError("frameWidth and frameHeight must be >= 1");
  }

  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    throw new RangeError("scaleFactor must be a positive finite number");
  }

  if (
    !Number.isFinite(logicalRect.x) ||
    !Number.isFinite(logicalRect.y) ||
    !Number.isFinite(logicalRect.width) ||
    !Number.isFinite(logicalRect.height)
  ) {
    throw new RangeError("logicalRect coordinates must be finite numbers");
  }

  const maxW = Math.floor(frameWidth);
  const maxH = Math.floor(frameHeight);

  const horizontal = clampAxis(logicalRect.x, logicalRect.width, maxW, scaleFactor);
  const vertical = clampAxis(logicalRect.y, logicalRect.height, maxH, scaleFactor);

  return {
    x: horizontal.origin,
    y: vertical.origin,
    width: horizontal.extent,
    height: vertical.extent,
  };
}

/** Scales and clamps a logical selection against a frame and crops via `cropper`. */
export function cropLogicalRegion(
  frame: Pick<CaptureFrame, "pngBuffer" | "width" | "height" | "scaleFactor">,
  logicalRect: LogicalRect,
  cropper: ImageCropper,
): { pngBuffer: Buffer; physicalRect: LogicalRect } {
  const physicalRect = scaleAndClampCropRect(
    logicalRect,
    frame.width,
    frame.height,
    frame.scaleFactor,
  );
  return {
    pngBuffer: cropper(frame.pngBuffer, physicalRect),
    physicalRect,
  };
}
