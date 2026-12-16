export {
  cropLogicalRegion,
  parsePngDimensions,
  scaleAndClampCropRect,
} from "./capture/crop.js";
export {
  captureViaScreenshotPortal,
  createScreenCaptureProvider,
  parsePortalRequestHandle,
  parsePortalResponseLine,
  type ExecFileLike,
  type PortalResponseSignal,
  type PortalScreenshotOptions,
} from "./capture/provider.js";
export {
  CaptureError,
  toCaptureError,
  type CaptureDeps,
  type CaptureErrorCode,
  type CaptureErrorOptions,
  type CaptureFrame,
  type CaptureRequestOptions,
  type ElectronCaptureFn,
  type ImageCropper,
  type LogicalRect,
  type PortalScreenshotFn,
  type RawCaptureResult,
  type ScreenCaptureProvider,
} from "./capture/types.js";
export {
  APP_DESKTOP_ID,
  ensureDesktopEntry,
  isAutostartEnabled,
  setAutostart,
  type XdgDirs,
} from "./desktop-entry/manager.js";
export {
  detectLinuxEnvironment,
  type LinuxDesktop,
  type LinuxEnvironment,
  type LinuxSessionType,
  parsePortalIntrospectionXml,
  type PortalAvailability,
} from "./env/detect.js";
