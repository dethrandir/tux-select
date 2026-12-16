import { describe, expect, it, vi } from "vitest";
import type { LinuxEnvironment } from "@tux-select/platform-linux";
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

describe("createShortcutManager", () => {
  it("restores the previous working shortcut when re-registration fails or receives empty input", () => {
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

    const initial = manager.register("Alt+Shift+Space");
    expect(initial).toEqual({
      registered: true,
      accelerator: "Alt+Shift+Space",
    });
    expect(registeredAccelerators.has("Alt+Shift+Space")).toBe(true);

    // Empty input does not unregister working hotkey
    const emptyRes = manager.register("   ");
    expect(emptyRes.registered).toBe(false);
    expect(registeredAccelerators.has("Alt+Shift+Space")).toBe(true);

    // Failed registration restores previous working hotkey
    const failRes = manager.register("Invalid++Key");
    expect(failRes.registered).toBe(false);
    expect(registeredAccelerators.has("Alt+Shift+Space")).toBe(true);

    // Throwing registration restores previous working hotkey
    const throwRes = manager.register("Throws++Key");
    expect(throwRes.registered).toBe(false);
    expect(registeredAccelerators.has("Alt+Shift+Space")).toBe(true);

    manager.unregisterAll();
    expect(registeredAccelerators.size).toBe(0);
  });
});
