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
