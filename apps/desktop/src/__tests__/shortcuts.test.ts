import { describe, expect, it, vi } from "vitest";
import type {
  DbusGlobalShortcutsHandle,
  DbusGlobalShortcutsOptions,
  LinuxEnvironment,
} from "@tux-select/platform-linux";
import { createShortcutManager } from "../shortcuts.js";

const x11Env: LinuxEnvironment = {
  sessionType: "x11",
  desktop: "gnome",
  portals: {
    globalShortcuts: false,
    screenCast: false,
    screenshot: false,
  },
};

const kdeWaylandEnv: LinuxEnvironment = {
  sessionType: "wayland",
  desktop: "kde",
  portals: {
    globalShortcuts: true,
    screenCast: true,
    screenshot: true,
  },
};

const gnomeWaylandEnv: LinuxEnvironment = {
  sessionType: "wayland",
  desktop: "gnome",
  portals: {
    globalShortcuts: true,
    screenCast: true,
    screenshot: true,
  },
};

describe("createShortcutManager", () => {
  it("restores the previous working shortcut when re-registration fails or receives empty input on X11", async () => {
    const registeredAccelerators = new Set<string>();
    const globalShortcut = {
      register: vi.fn((accel: string) => {
        if (accel === "Invalid++Key") {
          return false;
        }
        if (accel === "Throws++Key") {
          throw new Error("Bad accelerator");
        }
        registeredAccelerators.add(accel);
        return true;
      }),
      unregisterAll: vi.fn(() => {
        registeredAccelerators.clear();
      }),
    };

    const manager = createShortcutManager({
      globalShortcut,
      environment: x11Env,
      onTrigger: vi.fn(),
      log: vi.fn(),
    });

    const initial = await manager.register("Alt+Shift+Space");
    expect(initial).toEqual({
      registered: true,
      accelerator: "Alt+Shift+Space",
      backend: "electron",
    });
    expect(registeredAccelerators.has("Alt+Shift+Space")).toBe(true);

    // Empty input does not unregister working hotkey
    const emptyRes = await manager.register("   ");
    expect(emptyRes.registered).toBe(false);
    expect(registeredAccelerators.has("Alt+Shift+Space")).toBe(true);

    // Failed registration restores previous working hotkey
    const failRes = await manager.register("Invalid++Key");
    expect(failRes.registered).toBe(false);
    expect(registeredAccelerators.has("Alt+Shift+Space")).toBe(true);

    // Throwing registration restores previous working hotkey
    const throwRes = await manager.register("Throws++Key");
    expect(throwRes.registered).toBe(false);
    expect(registeredAccelerators.has("Alt+Shift+Space")).toBe(true);

    await manager.unregisterAll();
    expect(registeredAccelerators.size).toBe(0);
  });

  it("uses direct D-Bus GlobalShortcuts portal on KDE Wayland and always binds on startup", async () => {
    const closeMock = vi.fn(async () => {});
    const createPortalSession = vi.fn(
      async (opts: DbusGlobalShortcutsOptions): Promise<DbusGlobalShortcutsHandle> => ({
        sessionHandle: "/org/freedesktop/portal/desktop/session/1_1/tux_select",
        shortcutId: "tux-select-trigger",
        triggerDescription: "Meta+X",
        close: closeMock,
      }),
    );
    const globalShortcut = {
      register: vi.fn(() => true),
      unregisterAll: vi.fn(),
    };

    const onTrigger = vi.fn();
    const manager = createShortcutManager({
      globalShortcut,
      environment: kdeWaylandEnv,
      onTrigger,
      createPortalSession,
      log: vi.fn(),
    });

    const res = await manager.register("Super+X");
    expect(res).toEqual({
      registered: true,
      accelerator: "Super+X",
      backend: "dbus-portal",
    });
    expect(createPortalSession).toHaveBeenCalledWith(
      expect.objectContaining({
        accelerator: "Super+X",
        skipBindIfAlreadyBound: false,
      }),
    );
    expect(globalShortcut.register).not.toHaveBeenCalled();

    await manager.unregisterAll();
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it("skips re-binding existing shortcuts on GNOME Wayland startup unless forceRebind is set", async () => {
    const createPortalSession = vi.fn(
      async (): Promise<DbusGlobalShortcutsHandle> => ({
        sessionHandle: "/org/freedesktop/portal/desktop/session/1_2/tux_select",
        shortcutId: "tux-select-trigger",
        triggerDescription: "<Super>x",
        close: async () => {},
      }),
    );

    const manager = createShortcutManager({
      globalShortcut: { register: vi.fn(() => true), unregisterAll: vi.fn() },
      environment: gnomeWaylandEnv,
      onTrigger: vi.fn(),
      createPortalSession,
      log: vi.fn(),
    });

    await manager.register("Super+X");
    expect(createPortalSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ skipBindIfAlreadyBound: true }),
    );

    await manager.register("Super+A", { forceRebind: true });
    expect(createPortalSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ skipBindIfAlreadyBound: false }),
    );
  });

  it("falls back to Electron globalShortcut if direct D-Bus portal fails", async () => {
    const globalShortcut = {
      register: vi.fn(() => true),
      unregisterAll: vi.fn(),
    };

    const manager = createShortcutManager({
      globalShortcut,
      environment: kdeWaylandEnv,
      onTrigger: vi.fn(),
      createPortalSession: vi.fn(async () => {
        throw new Error("Portal unavailable");
      }),
      log: vi.fn(),
    });

    const res = await manager.register("Super+X");
    expect(res).toEqual({
      registered: true,
      accelerator: "Super+X",
      backend: "electron",
    });
    expect(globalShortcut.register).toHaveBeenCalledWith(
      "Super+X",
      expect.any(Function),
    );
  });
});
