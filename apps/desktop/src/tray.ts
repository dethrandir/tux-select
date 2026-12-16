import { createTranslator, resolveAppLanguage } from "@tux-select/core/i18n";
import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from "electron";

export interface TrayState {
  language: string;
  lastSessionId: string | null;
}

export interface TrayControllerOptions {
  iconPath: string;
  initialState: TrayState;
  onSelectAsk: () => void;
  onReopenLast: () => void;
  onOpenLastInOpenCode: () => void;
  onOpenSettings: () => void;
  onQuit: () => void;
}

export interface TrayController {
  update(patch: Partial<TrayState>): void;
  destroy(): void;
}

/**
 * Creates and manages the localized Linux system tray icon and context menu.
 */
export function createTrayController(
  options: TrayControllerOptions,
): TrayController {
  let state: TrayState = { ...options.initialState };

  const image = nativeImage.createFromPath(options.iconPath);
  const tray = new Tray(image);
  tray.setToolTip("Tux Select");

  const rebuildMenu = () => {
    const lang = resolveAppLanguage(state.language);
    const t = createTranslator(lang);
    const hasLastSession = Boolean(state.lastSessionId);

    const template: MenuItemConstructorOptions[] = [
      {
        label: t("tray.selectAsk"),
        click: () => options.onSelectAsk(),
      },
      {
        label: t("tray.reopenLast"),
        enabled: hasLastSession,
        click: () => options.onReopenLast(),
      },
      {
        label: t("tray.openLastInOpenCode"),
        enabled: hasLastSession,
        click: () => options.onOpenLastInOpenCode(),
      },
      { type: "separator" },
      {
        label: t("tray.settings"),
        click: () => options.onOpenSettings(),
      },
      {
        label: t("tray.quit"),
        click: () => options.onQuit(),
      },
    ];

    tray.setContextMenu(Menu.buildFromTemplate(template));
  };

  tray.on("click", () => {
    options.onSelectAsk();
  });

  rebuildMenu();

  return {
    update(patch: Partial<TrayState>) {
      state = { ...state, ...patch };
      rebuildMenu();
    },
    destroy() {
      tray.destroy();
    },
  };
}
