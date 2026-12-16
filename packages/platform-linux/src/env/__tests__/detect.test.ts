import { describe, expect, it } from "vitest";
import { detectLinuxEnvironment } from "../detect.js";

const FULL_PORTAL_XML = `<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"
  "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<node>
  <interface name="org.freedesktop.DBus.Introspectable">
    <method name="Introspect">
      <arg type="s" name="xml_data" direction="out"/>
    </method>
  </interface>
  <interface name="org.freedesktop.portal.GlobalShortcuts">
    <method name="CreateSession"/>
  </interface>
  <interface name="org.freedesktop.portal.ScreenCast">
    <method name="CreateSession"/>
  </interface>
  <interface name="org.freedesktop.portal.Screenshot">
    <method name="Screenshot"/>
  </interface>
</node>`;

const PARTIAL_PORTAL_XML = `<node>
  <!-- <interface name="org.freedesktop.portal.GlobalShortcuts"/> -->
  <interface name="org.freedesktop.portal.ScreenCast"/>
  <interface name="org.freedesktop.portal.Screenshot"/>
</node>`;

describe("detectLinuxEnvironment", () => {
  it("detects Wayland KDE with full portal support", async () => {
    const result = await detectLinuxEnvironment(
      {
        XDG_SESSION_TYPE: "wayland",
        WAYLAND_DISPLAY: "wayland-0",
        XDG_CURRENT_DESKTOP: "KDE",
      },
      async () => FULL_PORTAL_XML,
    );

    expect(result).toEqual({
      sessionType: "wayland",
      desktop: "kde",
      portals: {
        globalShortcuts: true,
        screenCast: true,
        screenshot: true,
      },
    });
  });

  it("detects Wayland GNOME from compound XDG_CURRENT_DESKTOP", async () => {
    const result = await detectLinuxEnvironment(
      {
        XDG_SESSION_TYPE: "wayland",
        WAYLAND_DISPLAY: "wayland-0",
        XDG_CURRENT_DESKTOP: "ubuntu:GNOME",
      },
      async () => PARTIAL_PORTAL_XML,
    );

    expect(result).toEqual({
      sessionType: "wayland",
      desktop: "gnome",
      portals: {
        globalShortcuts: false,
        screenCast: true,
        screenshot: true,
      },
    });
  });

  it("detects Wayland Hyprland from XDG_CURRENT_DESKTOP and signature fallback", async () => {
    const fromDesktop = await detectLinuxEnvironment(
      {
        XDG_SESSION_TYPE: "wayland",
        WAYLAND_DISPLAY: "wayland-1",
        XDG_CURRENT_DESKTOP: "Hyprland",
      },
      async () => FULL_PORTAL_XML,
    );

    expect(fromDesktop.sessionType).toBe("wayland");
    expect(fromDesktop.desktop).toBe("hyprland");

    const fromSignature = await detectLinuxEnvironment(
      {
        WAYLAND_DISPLAY: "wayland-1",
        HYPRLAND_INSTANCE_SIGNATURE: "abc123",
      },
      async () => "",
    );

    expect(fromSignature.sessionType).toBe("wayland");
    expect(fromSignature.desktop).toBe("hyprland");
  });

  it("detects Sway and COSMIC desktops", async () => {
    const sway = await detectLinuxEnvironment(
      {
        XDG_SESSION_TYPE: "wayland",
        XDG_CURRENT_DESKTOP: "sway",
      },
      async () => "",
    );
    expect(sway.desktop).toBe("sway");

    const cosmic = await detectLinuxEnvironment(
      {
        XDG_SESSION_TYPE: "wayland",
        XDG_CURRENT_DESKTOP: "COSMIC",
      },
      async () => "",
    );
    expect(cosmic.desktop).toBe("cosmic");
  });

  it("detects X11 XFCE", async () => {
    const result = await detectLinuxEnvironment(
      {
        XDG_SESSION_TYPE: "x11",
        DISPLAY: ":0",
        XDG_CURRENT_DESKTOP: "XFCE",
      },
      async () => "<node></node>",
    );

    expect(result).toEqual({
      sessionType: "x11",
      desktop: "xfce",
      portals: {
        globalShortcuts: false,
        screenCast: false,
        screenshot: false,
      },
    });
  });

  it("infers sessionType from DISPLAY/WAYLAND_DISPLAY and returns unknown/other when empty", async () => {
    const x11FromDisplay = await detectLinuxEnvironment(
      {
        DISPLAY: ":1",
        XDG_CURRENT_DESKTOP: "i3",
      },
      async () => "",
    );
    expect(x11FromDisplay.sessionType).toBe("x11");
    expect(x11FromDisplay.desktop).toBe("other");

    const emptyEnv = await detectLinuxEnvironment({}, async () => "");
    expect(emptyEnv).toEqual({
      sessionType: "unknown",
      desktop: "other",
      portals: {
        globalShortcuts: false,
        screenCast: false,
        screenshot: false,
      },
    });
  });

  it("degrades portals cleanly when introspectImpl rejects", async () => {
    const result = await detectLinuxEnvironment(
      {
        XDG_SESSION_TYPE: "wayland",
        XDG_CURRENT_DESKTOP: "KDE",
      },
      async () => {
        throw new Error("D-Bus unavailable");
      },
    );

    expect(result).toEqual({
      sessionType: "wayland",
      desktop: "kde",
      portals: {
        globalShortcuts: false,
        screenCast: false,
        screenshot: false,
      },
    });
  });

  it("degrades portals cleanly when dbus-send and gdbus are unavailable on PATH", async () => {
    const result = await detectLinuxEnvironment({
      PATH: "",
      XDG_SESSION_TYPE: "wayland",
      XDG_CURRENT_DESKTOP: "KDE",
    });

    expect(result).toEqual({
      sessionType: "wayland",
      desktop: "kde",
      portals: {
        globalShortcuts: false,
        screenCast: false,
        screenshot: false,
      },
    });
  });
});
