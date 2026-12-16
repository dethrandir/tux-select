import type { LinuxEnvironment } from "../env/detect.js";

/** Logical (DIP) rectangle in screen or overlay coordinates. */
export interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Captured monitor frame in physical pixels. */
export interface CaptureFrame {
  pngBuffer: Buffer;
  width: number;
  height: number;
  scaleFactor: number;
  newRestoreToken?: string;
}

/** Crops a physical-pixel region out of an encoded PNG buffer. */
export type ImageCropper = (
  pngBuffer: Buffer,
  physicalRect: LogicalRect,
) => Buffer;

export type CaptureErrorCode = "permission_denied" | "failed";

export interface CaptureErrorOptions {
  cause?: unknown;
  restoreTokenRejected?: boolean;
}

/** Typed error thrown when screen capture is cancelled, denied, or fails. */
export class CaptureError extends Error {
  readonly code: CaptureErrorCode;
  readonly restoreTokenRejected: boolean;
  override readonly cause?: unknown;

  constructor(
    code: CaptureErrorCode,
    message?: string,
    options?: CaptureErrorOptions,
  ) {
    super(
      message ??
        (code === "permission_denied"
          ? "Screen capture permission denied or cancelled"
          : "Screen capture failed"),
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "CaptureError";
    this.code = code;
    this.restoreTokenRejected = options?.restoreTokenRejected ?? false;
    this.cause = options?.cause;
  }
}

export interface CaptureRequestOptions {
  scaleFactor: number;
  restoreToken?: string;
}

export interface RawCaptureResult {
  pngBuffer: Buffer;
  width?: number;
  height?: number;
  newRestoreToken?: string;
}

/**
 * Injected Electron `desktopCapturer` adapter (implemented in `apps/desktop`).
 * Must perform on-demand single-frame capture without keeping a persistent
 * PipeWire stream open.
 */
export type ElectronCaptureFn = (
  opts: CaptureRequestOptions,
) => Promise<RawCaptureResult>;

/**
 * Optional override for the Wayland XDG `org.freedesktop.portal.Screenshot`
 * (`interactive: false`) call. Defaults to the built-in D-Bus `gdbus` helper.
 */
export type PortalScreenshotFn = (opts?: {
  timeoutMs?: number;
  parentWindow?: string;
}) => Promise<RawCaptureResult>;

export interface CaptureDeps {
  environment: LinuxEnvironment;
  electronCapture: ElectronCaptureFn;
  portalScreenshot?: PortalScreenshotFn;
  onClearRestoreToken?: () => void | Promise<void>;
  portalTimeoutMs?: number;
}

export interface ScreenCaptureProvider {
  captureActiveMonitor(opts: CaptureRequestOptions): Promise<CaptureFrame>;
}

/** Normalizes arbitrary thrown values into a typed `CaptureError`. */
export function toCaptureError(
  error: unknown,
  fallbackMessage = "Screen capture failed",
): CaptureError {
  if (error instanceof CaptureError) {
    return error;
  }
  const message =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : fallbackMessage;
  return new CaptureError("failed", message, { cause: error });
}
