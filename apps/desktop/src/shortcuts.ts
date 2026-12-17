import {
  createDbusGlobalShortcutsSession,
  type DbusGlobalShortcutsHandle,
  type DbusGlobalShortcutsOptions,
  type LinuxEnvironment,
} from "@tux-select/platform-linux";

export interface GlobalShortcutAdapter {
  register(accelerator: string, callback: () => void): boolean;
  unregisterAll(): void;
}

export interface ShortcutRegistrationResult {
  registered: boolean;
  accelerator: string;
  backend?: "dbus-portal" | "electron";
  fallbackHint?: string;
}

export interface ShortcutRegisterOptions {
  /** Forces BindShortcuts even on GNOME when the user explicitly changed the shortcut. */
  forceRebind?: boolean;
}

export interface ShortcutManager {
  register(
    accelerator: string,
    options?: ShortcutRegisterOptions,
  ): Promise<ShortcutRegistrationResult>;
  unregisterAll(): Promise<void>;
}

function buildCompositorFallbackHint(
  accelerator: string,
  env: LinuxEnvironment,
): string {
  if (env.sessionType === "windows") {
    const winXHint = /^(super|meta|cmd|command)\+x$/i.test(accelerator)
      ? " (Win+X is reserved by Windows; try Alt+X or Ctrl+Shift+Space in Settings.)"
      : " (Another app or Windows may already reserve this shortcut; try Alt+X in Settings.)";
    return `Global shortcut "${accelerator}" could not be registered on Windows.${winXHint}`;
  }
  const desktopLabel =
    env.desktop === "other" ? "your Wayland compositor" : env.desktop;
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
 * Registers the global trigger shortcut.
 *
 * On Wayland sessions where `org.freedesktop.portal.GlobalShortcuts` is exposed,
 * uses our direct pure-TS D-Bus portal session (which reliably activates shortcuts
 * on KDE Plasma 6 `kglobalaccel`, GNOME 48+, and Hyprland). Falls back cleanly to
 * Electron's `globalShortcut` on X11 or if the direct D-Bus portal fails.
 */
export function createShortcutManager(options: {
  globalShortcut: GlobalShortcutAdapter;
  environment: LinuxEnvironment;
  onTrigger: () => void;
  createPortalSession?: (
    opts: DbusGlobalShortcutsOptions,
  ) => Promise<DbusGlobalShortcutsHandle>;
  log?: (message: string) => void;
}): ShortcutManager {
  const log = options.log ?? ((msg: string) => console.info(msg));
  const createPortal =
    options.createPortalSession ?? createDbusGlobalShortcutsSession;

  let activeAccelerator: string | null = null;
  let activePortalHandle: DbusGlobalShortcutsHandle | null = null;
  let registrationGeneration = 0;

  const closePortalHandle = async (): Promise<void> => {
    const handle = activePortalHandle;
    activePortalHandle = null;
    if (handle) {
      await handle.close().catch(() => {});
    }
  };

  const restorePreviousElectron = (previous: string | null) => {
    if (!previous) {
      activeAccelerator = null;
      return;
    }
    try {
      const restored = options.globalShortcut.register(
        previous,
        options.onTrigger,
      );
      activeAccelerator = restored ? previous : null;
    } catch {
      activeAccelerator = null;
    }
  };

  return {
    async register(
      accelerator: string,
      registerOptions?: ShortcutRegisterOptions,
    ): Promise<ShortcutRegistrationResult> {
      const normalized = accelerator.trim();

      if (!normalized) {
        return {
          registered: false,
          accelerator,
          fallbackHint: "Shortcut accelerator is empty.",
        };
      }

      if (normalized === activeAccelerator && !registerOptions?.forceRebind) {
        return {
          registered: true,
          accelerator: normalized,
          backend: activePortalHandle ? "dbus-portal" : "electron",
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

      const gen = ++registrationGeneration;
      const previous = activeAccelerator;

      // Wayland with XDG GlobalShortcuts portal: bind directly over D-Bus first.
      if (
        options.environment.sessionType === "wayland" &&
        options.environment.portals.globalShortcuts
      ) {
        options.globalShortcut.unregisterAll();
        await closePortalHandle();
        if (gen !== registrationGeneration) {
          return { registered: false, accelerator: normalized };
        }

        try {
          const skipBindIfAlreadyBound =
            options.environment.desktop === "gnome" &&
            !registerOptions?.forceRebind;
          const handle = await createPortal({
            accelerator: normalized,
            onActivated: options.onTrigger,
            skipBindIfAlreadyBound,
            onError: (err) => {
              log(
                `[tux-select] GlobalShortcuts D-Bus session ended: ${err.message}`,
              );
            },
          });
          if (gen !== registrationGeneration) {
            await handle.close().catch(() => {});
            return { registered: false, accelerator: normalized };
          }
          activePortalHandle = handle;
          activeAccelerator = normalized;
          log(
            `[tux-select] Registered global shortcut "${normalized}" via D-Bus portal (${handle.triggerDescription}).`,
          );
          return {
            registered: true,
            accelerator: normalized,
            backend: "dbus-portal",
          };
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          log(
            `[tux-select] Direct D-Bus GlobalShortcuts failed (${detail}); falling back to Electron globalShortcut.`,
          );
          // Fall through to Electron fallback below
        }
      }

      options.globalShortcut.unregisterAll();

      try {
        const ok = options.globalShortcut.register(
          normalized,
          options.onTrigger,
        );
        if (!ok) {
          restorePreviousElectron(previous);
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
          backend: "electron",
        };
      } catch (error) {
        restorePreviousElectron(previous);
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

    async unregisterAll(): Promise<void> {
      registrationGeneration += 1;
      activeAccelerator = null;
      await closePortalHandle();
      options.globalShortcut.unregisterAll();
    },
  };
}
