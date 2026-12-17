import { execFile } from "node:child_process";

export type LinuxSessionType = "wayland" | "x11" | "windows" | "unknown";

export type LinuxDesktop =
  | "kde"
  | "gnome"
  | "hyprland"
  | "sway"
  | "cosmic"
  | "xfce"
  | "windows"
  | "other";

export interface PortalAvailability {
  globalShortcuts: boolean;
  screenCast: boolean;
  screenshot: boolean;
}

export interface LinuxEnvironment {
  sessionType: LinuxSessionType;
  desktop: LinuxDesktop;
  portals: PortalAvailability;
}

const PORTAL_BUS_NAME = "org.freedesktop.portal.Desktop";
const PORTAL_OBJECT_PATH = "/org/freedesktop/portal/desktop";
const INTROSPECT_TIMEOUT_MS = 1500;
const INTROSPECT_MAX_BUFFER = 1024 * 1024;

function createEmptyPortals(): PortalAvailability {
  return {
    globalShortcuts: false,
    screenCast: false,
    screenshot: false,
  };
}

function detectSessionType(env: NodeJS.ProcessEnv): LinuxSessionType {
  const sessionType = env.XDG_SESSION_TYPE?.trim().toLowerCase();
  if (sessionType === "wayland") {
    return "wayland";
  }
  if (sessionType === "x11") {
    return "x11";
  }

  if (env.WAYLAND_DISPLAY?.trim()) {
    return "wayland";
  }
  if (env.DISPLAY?.trim()) {
    return "x11";
  }

  return "unknown";
}

function matchDesktopToken(value: string | undefined): LinuxDesktop | null {
  if (!value) {
    return null;
  }

  const segments = value
    .split(":")
    .map((segment) => segment.trim().toLowerCase())
    .filter(Boolean);

  for (const segment of segments) {
    const words = segment.split(/[-_\s/]+/).filter(Boolean);
    if (words.includes("kde") || words.includes("plasma")) {
      return "kde";
    }
    if (words.includes("gnome")) {
      return "gnome";
    }
    if (words.includes("hyprland")) {
      return "hyprland";
    }
    if (words.includes("sway") || words.includes("swaywm")) {
      return "sway";
    }
    if (words.includes("cosmic")) {
      return "cosmic";
    }
    if (words.includes("xfce") || words.includes("xfce4")) {
      return "xfce";
    }
  }

  return null;
}

function detectDesktop(env: NodeJS.ProcessEnv): LinuxDesktop {
  const fromEnv =
    matchDesktopToken(env.XDG_CURRENT_DESKTOP) ??
    matchDesktopToken(env.XDG_SESSION_DESKTOP) ??
    matchDesktopToken(env.DESKTOP_SESSION);

  if (fromEnv) {
    return fromEnv;
  }

  if (env.HYPRLAND_INSTANCE_SIGNATURE?.trim()) {
    return "hyprland";
  }
  if (env.SWAYSOCK?.trim()) {
    return "sway";
  }
  if (env.KDE_FULL_SESSION?.trim().toLowerCase() === "true") {
    return "kde";
  }

  return "other";
}

function runCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        env,
        timeout: INTROSPECT_TIMEOUT_MS,
        maxBuffer: INTROSPECT_MAX_BUFFER,
      },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

async function defaultIntrospectPortals(
  env: NodeJS.ProcessEnv,
): Promise<string> {
  try {
    const output = await runCommand(
      "gdbus",
      [
        "introspect",
        "--session",
        "--dest",
        PORTAL_BUS_NAME,
        "--object-path",
        PORTAL_OBJECT_PATH,
        "--xml",
      ],
      env,
    );
    if (output.trim().length > 0) {
      return output;
    }
  } catch {
    // Fall back to dbus-send when gdbus is missing or fails.
  }

  return runCommand(
    "dbus-send",
    [
      "--session",
      `--dest=${PORTAL_BUS_NAME}`,
      "--type=method_call",
      "--print-reply=literal",
      PORTAL_OBJECT_PATH,
      "org.freedesktop.DBus.Introspectable.Introspect",
    ],
    env,
  );
}

/** Parses XDG Desktop Portal D-Bus introspection XML for supported interfaces. */
export function parsePortalIntrospectionXml(xml: string): PortalAvailability {
  if (!xml.trim()) {
    return createEmptyPortals();
  }

  const stripped = xml.replace(/<!--[\s\S]*?-->/g, "");
  const interfaces = new Set<string>();
  const interfacePattern = /<interface\b[^>]*\bname\s*=\s*["']([^"']+)["']/g;

  for (const match of stripped.matchAll(interfacePattern)) {
    const name = match[1];
    if (name) {
      interfaces.add(name);
    }
  }

  return {
    globalShortcuts: interfaces.has("org.freedesktop.portal.GlobalShortcuts"),
    screenCast: interfaces.has("org.freedesktop.portal.ScreenCast"),
    screenshot: interfaces.has("org.freedesktop.portal.Screenshot"),
  };
}

/**
 * Detects the active Linux display session type, desktop/compositor, and
 * XDG Desktop Portal interface availability.
 */
export async function detectLinuxEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  introspectImpl?: () => Promise<string>,
  platform: NodeJS.Platform = process.platform,
): Promise<LinuxEnvironment> {
  if (platform === "win32") {
    return {
      sessionType: "windows",
      desktop: "windows",
      portals: createEmptyPortals(),
    };
  }

  const sessionType = detectSessionType(env);
  const desktop = detectDesktop(env);

  let portals = createEmptyPortals();
  try {
    const xml = introspectImpl
      ? await introspectImpl()
      : await defaultIntrospectPortals(env);
    portals = parsePortalIntrospectionXml(xml);
  } catch {
    portals = createEmptyPortals();
  }

  return {
    sessionType,
    desktop,
    portals,
  };
}
