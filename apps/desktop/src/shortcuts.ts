import type { LinuxEnvironment } from "@tux-select/platform-linux";

export interface GlobalShortcutAdapter {
  register(accelerator: string, callback: () => void): boolean;
  unregisterAll(): void;
}

export interface ShortcutRegistrationResult {
  registered: boolean;
  accelerator: string;
  fallbackHint?: string;
}

export interface ShortcutManager {
  register(accelerator: string): ShortcutRegistrationResult;
  unregisterAll(): void;
}

function buildCompositorFallbackHint(
  accelerator: string,
  env: LinuxEnvironment,
): string {
  const desktopLabel = env.desktop === "other" ? "your Wayland compositor" : env.desktop;
  return [
    `Global shortcut "${accelerator}" could not be registered via ${
      env.sessionType === "wayland"
        ? `XDG GlobalShortcuts portal on ${desktopLabel}`
        : "X11"
    }.`,
    `Bind "tux-select trigger" to ${accelerator} in your compositor/desktop shortcut settings.`,
  ].join(" ");
}

/**
 * Registers the global trigger shortcut via Electron (including Wayland GlobalShortcutsPortal)
 * and logs a clean fallback hint for compositors that do not expose the portal.
 */
export function createShortcutManager(options: {
  globalShortcut: GlobalShortcutAdapter;
  environment: LinuxEnvironment;
  onTrigger: () => void;
  log?: (message: string) => void;
}): ShortcutManager {
  const log = options.log ?? ((msg: string) => console.info(msg));
  let activeAccelerator: string | null = null;

  const restorePrevious = (previous: string | null) => {
    if (!previous) {
      activeAccelerator = null;
      return;
    }
    try {
      const restored = options.globalShortcut.register(previous, options.onTrigger);
      activeAccelerator = restored ? previous : null;
    } catch {
      activeAccelerator = null;
    }
  };

  return {
    register(accelerator: string): ShortcutRegistrationResult {
      const normalized = accelerator.trim();

      if (!normalized) {
        return {
          registered: false,
          accelerator,
          fallbackHint: "Shortcut accelerator is empty.",
        };
      }

      if (normalized === activeAccelerator) {
        return {
          registered: true,
          accelerator: normalized,
        };
      }

      if (
        options.environment.sessionType === "wayland" &&
        !options.environment.portals.globalShortcuts
      ) {
        const fallbackHint = buildCompositorFallbackHint(
          normalized,
          options.environment,
        );
        log(`[tux-select] ${fallbackHint}`);
        return {
          registered: false,
          accelerator: normalized,
          fallbackHint,
        };
      }

      const previous = activeAccelerator;
      options.globalShortcut.unregisterAll();

      try {
        const ok = options.globalShortcut.register(normalized, options.onTrigger);
        if (!ok) {
          restorePrevious(previous);
          const fallbackHint = buildCompositorFallbackHint(
            normalized,
            options.environment,
          );
          log(`[tux-select] ${fallbackHint}`);
          return {
            registered: false,
            accelerator: normalized,
            fallbackHint,
          };
        }
        activeAccelerator = normalized;
        return {
          registered: true,
          accelerator: normalized,
        };
      } catch (error) {
        restorePrevious(previous);
        const detail = error instanceof Error ? error.message : String(error);
        const fallbackHint = `${buildCompositorFallbackHint(normalized, options.environment)} (${detail})`;
        log(`[tux-select] ${fallbackHint}`);
        return {
          registered: false,
          accelerator: normalized,
          fallbackHint,
        };
      }
    },

    unregisterAll(): void {
      activeAccelerator = null;
      options.globalShortcut.unregisterAll();
    },
  };
}
