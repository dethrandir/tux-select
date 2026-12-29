import path from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  screen,
  safeStorage,
} from "electron";
import {
  type AppConfig,
  type ConfigPatch,
  ConfigStore,
  detectOpenCodeInstall,
  launchHandoff,
  OpenAiCompatibleSttProvider,
  OpenCodeBridge,
  resolveHandoffPlan,
} from "@tux-select/core";
import {
  type CaptureFrame,
  CaptureError,
  computeAnchoredWidgetPosition,
  createIpcSocketServer,
  createScreenCaptureProvider,
  createWaylandKeepAboveHelper,
  cropLogicalRegion,
  detectLinuxEnvironment,
  ensureDesktopEntry,
  FLOATING_WIDGET_WINDOW_TITLE,
  getSocketPath,
  type IpcSocketServer,
  type LogicalPoint,
  type LogicalRect,
  parsePngDimensions,
  setAutostart,
  ShapeSyncController,
} from "@tux-select/platform-linux";
import { getKdeActiveOutputPosition } from "./interaction-display.js";
import {
  IPC_CHANNELS,
  type OpenCodeAgentOption,
  type OpenCodeModelOption,
  type OverlayInitPayload,
  type SessionUiUpdate,
} from "./ipc-contracts.js";
import {
  OverlayController,
  type OverlayWindowAdapter,
} from "./overlay-controller.js";
import { createSecretStore } from "./secret-store.js";
import { createShortcutManager, type ShortcutManager } from "./shortcuts.js";
import { createTrayController, type TrayController } from "./tray.js";

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "..");
const PRELOAD_PATH = path.join(import.meta.dirname, "preload.cjs");
const TRAY_ICON_PATH = path.join(DESKTOP_ROOT, "assets", "tray-icon.png");
const APP_ICON_PATH = path.join(DESKTOP_ROOT, "assets", "icon.png");
const CLI_BIN_PATH = path.join(DESKTOP_ROOT, "bin", "tux-select.mjs");
const MAIN_ENTRY_PATH = path.join(import.meta.dirname, "main.js");
const UI_INDEX_PATH = path.resolve(
  DESKTOP_ROOT,
  "../../packages/ui/dist/index.html",
);

// Platform-specific desktop identity & Wayland flags MUST be set before app.whenReady().
if (process.platform === "linux") {
  if (typeof app.setDesktopName === "function") {
    app.setDesktopName("dev.dethrandir.TuxSelect.desktop");
  }
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
  app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");
} else if (process.platform === "win32") {
  if (typeof app.setAppUserModelId === "function") {
    app.setAppUserModelId("dev.dethrandir.TuxSelect");
  }
}

function cropPngWithNativeImage(
  pngBuffer: Buffer,
  physicalRect: LogicalRect,
): Buffer {
  const image = nativeImage.createFromBuffer(pngBuffer, { scaleFactor: 1 });
  return image.crop(physicalRect).toPNG();
}

function approxEqual(a: number, b: number, tolerance = 2): boolean {
  return Math.abs(a - b) <= tolerance;
}

function alignFrameToWorkArea(
  frame: CaptureFrame,
  activeDisplay: Electron.Display,
  allDisplays: Electron.Display[],
): CaptureFrame {
  const { workArea, bounds } = activeDisplay;
  const targetW = Math.round(workArea.width * frame.scaleFactor);
  const targetH = Math.round(workArea.height * frame.scaleFactor);

  if (approxEqual(frame.width, targetW) && approxEqual(frame.height, targetH)) {
    return frame;
  }

  let cropOrigin: LogicalRect | null = null;
  const boundsW = Math.round(bounds.width * frame.scaleFactor);
  const boundsH = Math.round(bounds.height * frame.scaleFactor);

  if (approxEqual(frame.width, boundsW) && approxEqual(frame.height, boundsH)) {
    cropOrigin = {
      x: workArea.x - bounds.x,
      y: workArea.y - bounds.y,
      width: workArea.width,
      height: workArea.height,
    };
  } else if (allDisplays.length > 0) {
    const minX = Math.min(...allDisplays.map((d) => d.bounds.x));
    const minY = Math.min(...allDisplays.map((d) => d.bounds.y));
    const relX = workArea.x - minX;
    const relY = workArea.y - minY;
    if (
      relX >= 0 &&
      relY >= 0 &&
      Math.round((relX + workArea.width) * frame.scaleFactor) <= frame.width + 2 &&
      Math.round((relY + workArea.height) * frame.scaleFactor) <= frame.height + 2
    ) {
      cropOrigin = {
        x: relX,
        y: relY,
        width: workArea.width,
        height: workArea.height,
      };
    }
  }

  if (!cropOrigin) {
    return frame;
  }

  const cropped = cropLogicalRegion(frame, cropOrigin, cropPngWithNativeImage);
  const dims = parsePngDimensions(cropped.pngBuffer);
  return {
    pngBuffer: cropped.pngBuffer,
    width: dims.width,
    height: dims.height,
    scaleFactor: frame.scaleFactor,
    ...(frame.newRestoreToken ? { newRestoreToken: frame.newRestoreToken } : {}),
  };
}

function getActiveDisplay(): Electron.Display {
  try {
    const cursor = screen.getCursorScreenPoint();
    return screen.getDisplayNearestPoint(cursor);
  } catch {
    return screen.getPrimaryDisplay();
  }
}

interface RendererScreenMetrics {
  availLeft: number;
  availTop: number;
  width: number;
  height: number;
}

function matchDisplayByRendererScreen(
  displays: Electron.Display[],
  metrics: RendererScreenMetrics,
  fallback: Electron.Display,
): Electron.Display {
  const exactWorkArea = displays.find(
    (d) =>
      d.workArea.x === metrics.availLeft && d.workArea.y === metrics.availTop,
  );
  if (exactWorkArea) {
    return exactWorkArea;
  }
  const exactBounds = displays.find(
    (d) => d.bounds.x === metrics.availLeft && d.bounds.y === metrics.availTop,
  );
  if (exactBounds) {
    return exactBounds;
  }
  let best = fallback;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const d of displays) {
    const dx = d.workArea.x - metrics.availLeft;
    const dy = d.workArea.y - metrics.availTop;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

async function resolveActualWaylandDisplay(
  win: BrowserWindow,
  fallback: Electron.Display,
  isWayland: boolean,
): Promise<Electron.Display> {
  const displays = screen.getAllDisplays();
  if (!isWayland || displays.length <= 1 || win.isDestroyed()) {
    return fallback;
  }

  // Wayland sends wl_surface::enter(wl_output) shortly after mapping the window,
  // updating Chromium's window.screen.availLeft/availTop to the actual monitor
  // KWin/compositor placed the overlay on.
  const deadline = Date.now() + 200;
  let matched = fallback;
  while (Date.now() < deadline && !win.isDestroyed()) {
    try {
      const metrics = (await win.webContents.executeJavaScript(
        "({ availLeft: Number(window.screen.availLeft || 0), availTop: Number(window.screen.availTop || 0), width: Number(window.screen.width || 0), height: Number(window.screen.height || 0) })",
      )) as RendererScreenMetrics;
      matched = matchDisplayByRendererScreen(displays, metrics, fallback);
      if (matched.id !== fallback.id) {
        return matched;
      }
    } catch {
      return fallback;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return matched;
}

async function testSttEndpoint(
  baseUrl: string,
  apiKey: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  if (!normalized) {
    return { ok: false, error: "STT endpoint URL is not configured." };
  }

  const headers: Record<string, string> = {};
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(`${normalized}/models`, {
      method: "GET",
      headers,
      signal: controller.signal,
    });

    if (response.ok) {
      return { ok: true };
    }
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        error: `Authentication failed (HTTP ${response.status})`,
      };
    }
    if (response.status === 404 || response.status === 405) {
      const probe = await fetch(`${normalized}/audio/transcriptions`, {
        method: "OPTIONS",
        headers,
        signal: controller.signal,
      }).catch(() => null);
      if (probe && probe.status < 500 && probe.status !== 401 && probe.status !== 403) {
        return { ok: true };
      }
    }
    return {
      ok: false,
      error: `STT endpoint returned HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function startDaemon(): Promise<void> {
  const argv = process.argv;
  const triggerOnReady = argv.includes("--trigger-on-ready");
  const openSettingsOnReady = argv.includes("--open-settings");

  const configStore = new ConfigStore();
  const secretStore = createSecretStore({ safeStorage });
  const openCodeBridge = new OpenCodeBridge();
  const environment = await detectLinuxEnvironment();
  const ozonePlatform = app.commandLine.getSwitchValue("ozone-platform");
  const nativeWaylandWindows =
    environment.sessionType === "wayland" && ozonePlatform !== "x11";
  const x11Windows =
    process.platform === "linux" &&
    (ozonePlatform === "x11" ||
      (environment.sessionType === "x11" && ozonePlatform !== "wayland"));

  if (process.platform === "linux") {
    await ensureDesktopEntry(CLI_BIN_PATH, { iconPath: APP_ICON_PATH }).catch(
      (err) => {
        console.warn("[tux-select] Failed to write .desktop entry:", err);
      },
    );
  }

  const autostartOpts = {
    iconPath: APP_ICON_PATH,
    electronBinary: process.execPath,
    mainEntry: MAIN_ENTRY_PATH,
  };

  const initialConfig = await configStore.load();
  if (initialConfig.autostart) {
    await setAutostart(true, CLI_BIN_PATH, autostartOpts).catch((err) => {
      console.warn("[tux-select] Failed to ensure autostart entry:", err);
    });
  }

  let overlayWin: BrowserWindow | null = null;
  let settingsWin: BrowserWindow | null = null;
  let onboardingWin: BrowserWindow | null = null;
  let shapeSync: ShapeSyncController | null = null;
  let currentOverlayDisplay: Electron.Display | null = null;
  let overlayCompactActive = false;
  let lastCompactSize: { width: number; height: number } | null = null;
  let lastSelectionAnchor: LogicalRect | LogicalPoint | null = null;
  let trayController: TrayController | null = null;
  let shortcutManager: ShortcutManager | null = null;
  let ipcServer: IpcSocketServer | null = null;
  const keepAboveHelper = createWaylandKeepAboveHelper({
    environment,
    log: (msg) => console.info(msg),
  });

  const baseCaptureProvider = createScreenCaptureProvider({
    environment,
    electronCapture: async ({ scaleFactor }) => {
      const display = currentOverlayDisplay ?? getActiveDisplay();
      const width = Math.max(1, Math.round(display.bounds.width * scaleFactor));
      const height = Math.max(1, Math.round(display.bounds.height * scaleFactor));
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width, height },
      });
      const matched =
        sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
      if (!matched) {
        throw new CaptureError(
          "failed",
          "Electron desktopCapturer returned no screen source",
        );
      }
      const pngBuffer = matched.thumbnail.toPNG();
      const dims = parsePngDimensions(pngBuffer);
      return { pngBuffer, width: dims.width, height: dims.height };
    },
    onClearRestoreToken: async () => {
      await configStore.save({ capture: { restoreToken: null } });
    },
  });

  const captureProvider = {
    async captureActiveMonitor(opts: {
      scaleFactor: number;
      restoreToken?: string;
    }): Promise<CaptureFrame> {
      const allDisplays = screen.getAllDisplays();
      const raw = await baseCaptureProvider.captureActiveMonitor(opts);
      // On Wayland multi-monitor before the overlay is mapped, defer monitor
      // cropping until window.open() discovers the compositor's actual output.
      if (
        nativeWaylandWindows &&
        allDisplays.length > 1 &&
        !currentOverlayDisplay
      ) {
        return raw;
      }
      const display = currentOverlayDisplay ?? getActiveDisplay();
      return alignFrameToWorkArea(raw, display, allDisplays);
    },
  };

  const openSettingsWindow = (
    display = nativeWaylandWindows ? null : getActiveDisplay(),
  ) => {
    const workArea = display?.workArea;
    const width = Math.min(560, workArea?.width ?? 560);
    const height = Math.min(540, workArea?.height ?? 540);
    const bounds = workArea && {
      x: workArea.x + Math.round((workArea.width - width) / 2),
      y: workArea.y + Math.round((workArea.height - height) / 2),
      width,
      height,
    };

    if (settingsWin && !settingsWin.isDestroyed()) {
      if (settingsWin.isMinimized()) settingsWin.restore();
      if (
        display && bounds &&
        screen.getDisplayMatching(settingsWin.getBounds()).id !== display.id
      ) {
        settingsWin.setBounds(bounds);
      }
      settingsWin.focus();
      return;
    }

    const win = new BrowserWindow({
      width,
      height,
      ...bounds,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      skipTaskbar: false,
      icon: APP_ICON_PATH,
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    settingsWin = win;
    win.on("closed", () => {
      if (settingsWin === win) {
        settingsWin = null;
      }
    });
    void win.loadFile(UI_INDEX_PATH, { query: { view: "settings" } });
  };

  const openSettingsFromWindow = (sourceWindow: BrowserWindow | null) => {
    openSettingsWindow(!nativeWaylandWindows && sourceWindow
      ? screen.getDisplayMatching(sourceWindow.getBounds())
      : undefined);
  };

  const resolveKdeXWaylandDisplay = async (): Promise<Electron.Display | undefined> => {
    if (
      x11Windows && environment.sessionType === "wayland" &&
      environment.desktop === "kde" && screen.getAllDisplays().length > 1
    ) {
      const origin = await getKdeActiveOutputPosition();
      if (origin) {
        return screen.getAllDisplays().find(({ bounds }) =>
          bounds.x === origin.x && bounds.y === origin.y);
      }
    }
  };

  const openSettingsFromTray = async () => {
    const fallbackDisplay = nativeWaylandWindows ? null : getActiveDisplay();
    openSettingsWindow(await resolveKdeXWaylandDisplay() ?? fallbackDisplay);
  };

  const openOnboardingWindow = () => {
    if (onboardingWin && !onboardingWin.isDestroyed()) {
      onboardingWin.focus();
      return;
    }

    const win = new BrowserWindow({
      width: 520,
      height: 430,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      skipTaskbar: false,
      icon: APP_ICON_PATH,
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    onboardingWin = win;
    win.on("closed", () => {
      if (onboardingWin === win) {
        onboardingWin = null;
      }
    });
    void win.loadFile(UI_INDEX_PATH, { query: { view: "onboarding" } });
  };

  const windowAdapter: OverlayWindowAdapter = {
    isOpen: () => Boolean(overlayWin && !overlayWin.isDestroyed()),

    async open(payload: OverlayInitPayload): Promise<void> {
      const display = currentOverlayDisplay ?? getActiveDisplay();
      currentOverlayDisplay = display;
      const { workArea } = display;

      const isWayland = environment.sessionType === "wayland";
      const isWindows = environment.sessionType === "windows";
      const useCompactWidget = isWayland || isWindows;
      const COMPACT_DEFAULT_WIDTH = 444;
      const COMPACT_DEFAULT_HEIGHT = 240;

      if (overlayWin && !overlayWin.isDestroyed()) {
        if (payload.mode === "select") {
          if (!nativeWaylandWindows) {
            overlayWin.setResizable(true);
            overlayWin.setBounds(workArea);
            overlayWin.setResizable(false);
          } else if (overlayCompactActive) {
            overlayWin.hide();
            overlayWin.setResizable(true);
            overlayWin.setSize(workArea.width, workArea.height);
            overlayWin.setResizable(false);
          }
          overlayCompactActive = false;
          lastCompactSize = null;
          shapeSync?.resetFullSurface();
        }
        overlayWin.show();
        overlayWin.focus();
        if (nativeWaylandWindows && payload.mode === "select") {
          const actualDisplay = await resolveActualWaylandDisplay(
            overlayWin,
            display,
            nativeWaylandWindows,
          );
          currentOverlayDisplay = actualDisplay;
          if (!overlayWin.isDestroyed() && !overlayCompactActive) {
            const targetW = actualDisplay.workArea.width;
            const targetH = actualDisplay.workArea.height;
            const currentBounds = overlayWin.getBounds();
            if (
              currentBounds.width !== targetW ||
              currentBounds.height !== targetH
            ) {
              overlayWin.setResizable(true);
              overlayWin.setSize(targetW, targetH);
              overlayWin.setResizable(false);
            }
          }
        }
        if (overlayWin && !overlayWin.isDestroyed()) {
          overlayWin.webContents.send(IPC_CHANNELS.overlayInit, payload);
        }
        return;
      }

      const startCompact = useCompactWidget && payload.mode === "widget";
      const initialWidth = startCompact ? COMPACT_DEFAULT_WIDTH : workArea.width;
      const initialHeight = startCompact
        ? COMPACT_DEFAULT_HEIGHT
        : workArea.height;
      const initialX = startCompact
        ? workArea.x + Math.max(0, Math.round((workArea.width - initialWidth) / 2))
        : workArea.x;
      const initialY = startCompact
        ? workArea.y + Math.max(0, Math.round((workArea.height - initialHeight) / 2))
        : workArea.y;

      const win = new BrowserWindow({
        ...(nativeWaylandWindows ? {} : { x: initialX, y: initialY }),
        title: FLOATING_WIDGET_WINDOW_TITLE,
        width: initialWidth,
        height: initialHeight,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        alwaysOnTop: true,
        skipTaskbar: true,
        hasShadow: false,
        resizable: false,
        movable: true,
        focusable: true,
        show: false,
        icon: APP_ICON_PATH,
        webPreferences: {
          preload: PRELOAD_PATH,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        },
      });

      win.setAlwaysOnTop(true, "screen-saver");
      win.on("page-title-updated", (event) => {
        event.preventDefault();
      });
      if (typeof win.setVisibleOnAllWorkspaces === "function") {
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      }

      overlayWin = win;
      overlayCompactActive = startCompact;
      lastCompactSize = startCompact
        ? { width: initialWidth, height: initialHeight }
        : null;
      shapeSync = new ShapeSyncController({
        // An empty shape can make transparent X11/XWayland windows invisible.
        getFullSurface: x11Windows
          ? () => {
            const { width, height } = win.getBounds();
            return { x: 0, y: 0, width, height };
          }
          : undefined,
        setShape: (rects) => {
          if (!win.isDestroyed()) {
            win.setShape(rects);
          }
        },
      });

      win.on("closed", () => {
        if (overlayWin === win) {
          overlayWin = null;
          shapeSync = null;
          currentOverlayDisplay = null;
          overlayCompactActive = false;
          lastCompactSize = null;
        }
      });

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          win.removeListener("closed", onClosed);
          if (!win.isDestroyed()) {
            win.webContents.removeListener("did-finish-load", onFinishLoad);
            win.webContents.removeListener("did-fail-load", onFailLoad);
          }
          resolve();
        };

        const onFinishLoad = () => {
          void (async () => {
            if (!win.isDestroyed()) {
              if (payload.mode === "select") {
                shapeSync?.resetFullSurface();
              }
              win.show();
              win.focus();

              const actualDisplay = await resolveActualWaylandDisplay(
                win,
                display,
                nativeWaylandWindows,
              );
              currentOverlayDisplay = actualDisplay;
              if (!win.isDestroyed() && !overlayCompactActive) {
                const targetW = actualDisplay.workArea.width;
                const targetH = actualDisplay.workArea.height;
                const currentBounds = win.getBounds();
                if (
                  currentBounds.width !== targetW ||
                  currentBounds.height !== targetH
                ) {
                  win.setResizable(true);
                  win.setSize(targetW, targetH);
                  win.setResizable(false);
                }
              }
            }
            finish();
          })();
        };

        const onFailLoad = (
          _event: Electron.Event,
          errorCode: number,
          errorDescription: string,
        ) => {
          console.error(
            `[tux-select] Overlay failed to load (${errorCode}): ${errorDescription}`,
          );
          finish();
        };

        const onClosed = () => {
          finish();
        };

        win.webContents.once("did-finish-load", onFinishLoad);
        win.webContents.once("did-fail-load", onFailLoad);
        win.once("closed", onClosed);
        void win.loadFile(UI_INDEX_PATH).catch((err) => {
          console.error("[tux-select] Failed to load overlay file:", err);
          finish();
        });
      });
    },

    sendInit(payload: OverlayInitPayload): void {
      if (overlayWin && !overlayWin.isDestroyed()) {
        overlayWin.webContents.send(IPC_CHANNELS.overlayInit, payload);
      }
    },

    sendSessionUpdate(update: SessionUiUpdate): void {
      if (overlayWin && !overlayWin.isDestroyed()) {
        overlayWin.webContents.send(IPC_CHANNELS.sessionUpdate, update);
      }
    },

    close(): void {
      const win = overlayWin;
      overlayWin = null;
      shapeSync = null;
      currentOverlayDisplay = null;
      overlayCompactActive = false;
      lastCompactSize = null;
      lastSelectionAnchor = null;
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
    },

    updateShape(rect: LogicalRect): void {
      if (
        environment.sessionType === "wayland" ||
        environment.sessionType === "windows"
      ) {
        const win = overlayWin;
        if (!win || win.isDestroyed()) {
          return;
        }
        const display = currentOverlayDisplay ?? getActiveDisplay();
        const pad = 24;
        const targetW = Math.min(
          display.workArea.width,
          Math.max(320, Math.ceil(rect.width) + pad),
        );
        const targetH = Math.min(
          display.workArea.height,
          Math.max(120, Math.ceil(rect.height) + pad),
        );

        if (!overlayCompactActive) {
          overlayCompactActive = true;
          lastCompactSize = { width: targetW, height: targetH };
          if (environment.sessionType === "wayland") {
            // Recreate the Wayland xdg_toplevel so KWin/Mutter shrinks
            // wl_surface.set_input_region to the card bounds and places it cleanly.
            win.hide();
            win.setResizable(true);
            win.setSize(targetW, targetH);
            win.setResizable(false);
            win.show();
            win.focus();
            void keepAboveHelper.ensurePinned();
            return;
          }

          // On Windows, position the compact window directly beside the user's
          // selection (or cursor) with native always-on-top and zero setShape DPI issues.
          const anchor = lastSelectionAnchor ?? {
            x: Math.round(display.workArea.width / 2),
            y: Math.round(display.workArea.height / 2),
          };
          const pos = computeAnchoredWidgetPosition({
            anchor,
            widgetSize: { width: targetW, height: targetH },
            workArea: {
              x: 0,
              y: 0,
              width: display.workArea.width,
              height: display.workArea.height,
            },
            margin: 12,
          });
          win.setResizable(true);
          win.setBounds({
            x: display.workArea.x + pos.x,
            y: display.workArea.y + pos.y,
            width: targetW,
            height: targetH,
          });
          win.setResizable(false);
          win.setAlwaysOnTop(true, "screen-saver");
          win.show();
          win.focus();
          return;
        }

        if (
          lastCompactSize?.width === targetW &&
          lastCompactSize?.height === targetH
        ) {
          return;
        }
        lastCompactSize = { width: targetW, height: targetH };
        if (environment.sessionType === "windows") {
          const cur = win.getBounds();
          const maxX = Math.max(
            display.workArea.x,
            display.workArea.x + display.workArea.width - targetW,
          );
          const maxY = Math.max(
            display.workArea.y,
            display.workArea.y + display.workArea.height - targetH,
          );
          const clampedX = Math.min(Math.max(cur.x, display.workArea.x), maxX);
          const clampedY = Math.min(Math.max(cur.y, display.workArea.y), maxY);
          win.setResizable(true);
          win.setBounds({
            x: clampedX,
            y: clampedY,
            width: targetW,
            height: targetH,
          });
          win.setResizable(false);
          return;
        }
        win.setResizable(true);
        win.setSize(targetW, targetH);
        win.setResizable(false);
        return;
      }

      shapeSync?.applyWidgetRect(rect);
    },

    beginDrag(): void {
      if (
        environment.sessionType !== "wayland" &&
        environment.sessionType !== "windows"
      ) {
        shapeSync?.beginDrag();
      }
    },

    endDrag(rect: LogicalRect): void {
      if (
        environment.sessionType !== "wayland" &&
        environment.sessionType !== "windows"
      ) {
        shapeSync?.endDrag(rect);
      }
    },

    getWindowMode(): "shaped" | "compact" {
      return environment.sessionType === "wayland" ||
        environment.sessionType === "windows"
        ? "compact"
        : "shaped";
    },

    getWorkArea(): LogicalRect {
      const display = currentOverlayDisplay ?? getActiveDisplay();
      currentOverlayDisplay = display;
      return {
        x: 0,
        y: 0,
        width: display.workArea.width,
        height: display.workArea.height,
      };
    },

    getScaleFactor(): number {
      const display = currentOverlayDisplay ?? getActiveDisplay();
      return display.scaleFactor || 1;
    },

    getResolvedTheme(mode: "system" | "dark" | "light"): "dark" | "light" {
      if (mode === "light" || mode === "dark") {
        return mode;
      }
      return nativeTheme.shouldUseDarkColors ? "dark" : "light";
    },

    async hideForCapture(): Promise<void> {
      if (nativeWaylandWindows) currentOverlayDisplay = null;
      if (overlayWin && !overlayWin.isDestroyed()) {
        overlayWin.hide();
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    },

    showAfterCapture(): void {
      if (overlayWin && !overlayWin.isDestroyed()) {
        overlayWin.show();
        overlayWin.focus();
      }
    },

    alignCapturedFrame(frame: CaptureFrame): {
      frame: CaptureFrame;
      workArea: LogicalRect;
    } {
      const display = currentOverlayDisplay ?? getActiveDisplay();
      const aligned = alignFrameToWorkArea(
        frame,
        display,
        screen.getAllDisplays(),
      );
      return {
        frame: aligned,
        workArea: {
          x: 0,
          y: 0,
          width: display.workArea.width,
          height: display.workArea.height,
        },
      };
    },
  };

  const overlayController = new OverlayController({
    bridge: openCodeBridge,
    configStore,
    captureProvider,
    cropRegion: (frame, rect) =>
      cropLogicalRegion(frame, rect, cropPngWithNativeImage).pngBuffer,
    handoff: {
      detect: () => detectOpenCodeInstall(),
      resolvePlan: resolveHandoffPlan,
      launch: launchHandoff,
    },
    stt: {
      hasApiKey: () => secretStore.hasSttApiKey(),
      getApiKey: () => secretStore.getSttApiKey(),
      transcribe: async (opts) => {
        const provider = OpenAiCompatibleSttProvider({
          baseUrl: opts.baseUrl,
          model: opts.model,
          apiKey: opts.apiKey,
        });
        const result = await provider.transcribe(opts.audio, {
          mimeType: opts.mimeType,
          language: opts.language,
        });
        return { text: result.text };
      },
    },
    window: windowAdapter,
    onStateChange: ({ lastSessionId }) => {
      trayController?.update({ lastSessionId });
    },
    onOpenSettings: () => openSettingsFromWindow(overlayWin),
    copyText: (text) => {
      clipboard.writeText(text);
    },
  });

  // Register IPC handlers
  ipcMain.handle(IPC_CHANNELS.overlayGetInitialPayload, () =>
    overlayController.getInitialPayload(),
  );
  ipcMain.handle(
    IPC_CHANNELS.overlayRegionSelected,
    (_event, rect: LogicalRect) => {
      lastSelectionAnchor = rect;
      return overlayController.regionSelected(rect);
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.overlayTypeToSkip,
    (_event, initialText: string, cursor?: LogicalPoint) => {
      if (cursor) {
        lastSelectionAnchor = cursor;
      }
      return overlayController.typeToSkip(initialText, cursor);
    },
  );
  ipcMain.on(IPC_CHANNELS.overlayUpdateShape, (_event, rect: LogicalRect) => {
    overlayController.updateShape(rect);
  });
  ipcMain.on(IPC_CHANNELS.overlayBeginDrag, () => {
    overlayController.beginDrag();
  });
  ipcMain.on(IPC_CHANNELS.overlayEndDrag, (_event, rect: LogicalRect) => {
    overlayController.endDrag(rect);
  });
  ipcMain.on(IPC_CHANNELS.overlayDismiss, (event) => {
    if (
      settingsWin &&
      !settingsWin.isDestroyed() &&
      event.sender.id === settingsWin.webContents.id
    ) {
      settingsWin.close();
      return;
    }
    if (
      onboardingWin &&
      !onboardingWin.isDestroyed() &&
      event.sender.id === onboardingWin.webContents.id
    ) {
      onboardingWin.close();
      return;
    }
    overlayController.dismiss();
  });

  ipcMain.handle(IPC_CHANNELS.appOpenSettings, (event) => {
    openSettingsFromWindow(BrowserWindow.fromWebContents(event.sender));
  });
  ipcMain.handle(IPC_CHANNELS.appCopyText, (_event, text: string) => {
    overlayController.copyText(text);
  });

  ipcMain.handle(IPC_CHANNELS.sessionSendMessage, (_event, text: string) =>
    overlayController.sendMessage(text),
  );
  ipcMain.handle(
    IPC_CHANNELS.sessionReplyPermission,
    (_event, permissionId: string, decision: "allow" | "deny") =>
      overlayController.replyPermission(permissionId, decision),
  );
  ipcMain.handle(IPC_CHANNELS.sessionHandoff, () =>
    overlayController.handoffToOpenCode(),
  );

  ipcMain.handle(
    IPC_CHANNELS.voiceTranscribe,
    (_event, audioBytes: Uint8Array, mimeType: string) =>
      overlayController.transcribeAudio(audioBytes, mimeType),
  );
  ipcMain.handle(IPC_CHANNELS.voiceCancelAutoListen, () =>
    overlayController.cancelAutoListen(),
  );

  ipcMain.handle(IPC_CHANNELS.configGet, () => configStore.load());
  ipcMain.handle(
    IPC_CHANNELS.configUpdate,
    async (_event, patch: ConfigPatch): Promise<AppConfig> => {
      const updated = await configStore.save(patch);
      if (patch.autostart !== undefined) {
        await setAutostart(updated.autostart, CLI_BIN_PATH, autostartOpts).catch(
          (err) => {
            console.warn("[tux-select] Failed to update autostart:", err);
          },
        );
      }
      if (patch.shortcut !== undefined) {
        await shortcutManager?.register(updated.shortcut, { forceRebind: true });
      }
      if (patch.language !== undefined) {
        trayController?.update({ language: updated.language });
      }
      return updated;
    },
  );

  ipcMain.handle(IPC_CHANNELS.voiceHasApiKey, () =>
    secretStore.hasSttApiKey(),
  );
  ipcMain.handle(IPC_CHANNELS.voiceSetApiKey, (_event, key: string | null) =>
    secretStore.setSttApiKey(key),
  );
  ipcMain.handle(IPC_CHANNELS.voiceTestStt, async () => {
    const cfg = await configStore.load();
    const apiKey = await secretStore.getSttApiKey();
    return testSttEndpoint(cfg.voice.baseUrl, apiKey);
  });

  ipcMain.handle(IPC_CHANNELS.opencodeStatus, () =>
    openCodeBridge.ensureConnected(),
  );
  ipcMain.handle(
    IPC_CHANNELS.opencodeListModels,
    async (): Promise<OpenCodeModelOption[]> => {
      const cfg = await configStore.load();
      const models = await openCodeBridge.listModels(cfg.opencode.workspaceDir);
      return models.map((m) => ({
        id: m.id,
        modelID: m.modelID,
        providerID: m.providerID,
        name: m.name,
        enabled: m.enabled,
        variants: m.variants,
      }));
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.opencodeListAgents,
    async (): Promise<OpenCodeAgentOption[]> => {
      const cfg = await configStore.load();
      const agents = await openCodeBridge.listAgents(cfg.opencode.workspaceDir);
      return agents.map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        mode: a.mode,
        hidden: a.hidden,
      }));
    },
  );
  ipcMain.handle(IPC_CHANNELS.opencodeDetectedInstall, () =>
    detectOpenCodeInstall(),
  );
  ipcMain.handle(IPC_CHANNELS.envLinux, () => environment);
  ipcMain.handle(IPC_CHANNELS.onboardingComplete, async () => {
    await configStore.save({ onboardingCompleted: true });
  });
  ipcMain.handle(IPC_CHANNELS.captureRequestWaylandPermission, async () => {
    try {
      const cfg = await configStore.load();
      const display = getActiveDisplay();
      const frame = await captureProvider.captureActiveMonitor({
        scaleFactor: display.scaleFactor || 1,
        restoreToken: cfg.capture.restoreToken,
      });
      if (
        frame.newRestoreToken &&
        frame.newRestoreToken !== cfg.capture.restoreToken
      ) {
        await configStore.save({
          capture: { restoreToken: frame.newRestoreToken },
        });
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  let latestTrigger = 0;
  const safeTrigger = () => {
    const request = ++latestTrigger;
    const fallbackDisplay = nativeWaylandWindows ? null : getActiveDisplay();
    void resolveKdeXWaylandDisplay()
      .then((kwinDisplay) => {
        if (request !== latestTrigger) return;
        const display = kwinDisplay ?? fallbackDisplay;
        return overlayController.trigger(display ? () => {
          currentOverlayDisplay = display;
        } : undefined);
      })
      .catch((err) => {
        console.error("[tux-select] trigger failed:", err);
      });
  };

  // Tray & Shortcuts & IPC Socket
  trayController = createTrayController({
    iconPath: TRAY_ICON_PATH,
    initialState: {
      language: initialConfig.language,
      lastSessionId: overlayController.getLastSessionId(),
    },
    onSelectAsk: safeTrigger,
    onReopenLast: () => {
      void overlayController.reopenLastSession().catch((err) => {
        console.error("[tux-select] reopenLastSession failed:", err);
      });
    },
    onOpenLastInOpenCode: () => {
      void overlayController.openLastInOpenCode().catch((err) => {
        console.error("[tux-select] openLastInOpenCode failed:", err);
      });
    },
    onOpenSettings: () => {
      void openSettingsFromTray();
    },
    onQuit: () => {
      app.quit();
    },
  });

  await keepAboveHelper.ensurePinned();

  ipcServer = await createIpcSocketServer(getSocketPath(), (cmd) => {
    if (cmd === "trigger") {
      safeTrigger();
    } else if (cmd === "settings") {
      openSettingsWindow();
    }
  });

  shortcutManager = createShortcutManager({
    globalShortcut,
    environment,
    onTrigger: safeTrigger,
  });
  // Register global shortcut asynchronously so a first-run KDE/GNOME portal
  // confirmation dialog never blocks tray or IPC socket readiness.
  void shortcutManager.register(initialConfig.shortcut).catch((err) => {
    console.warn("[tux-select] Global shortcut registration error:", err);
  });

  app.on("second-instance", (_event, secondArgv) => {
    if (secondArgv.includes("--trigger-on-ready")) {
      safeTrigger();
    } else if (secondArgv.includes("--open-settings")) {
      openSettingsWindow();
    }
  });

  const cleanup = async () => {
    await shortcutManager?.unregisterAll().catch(() => {});
    await keepAboveHelper.dispose().catch(() => {});
    trayController?.destroy();
    await ipcServer?.close().catch(() => {});
  };

  app.on("before-quit", () => {
    void cleanup();
  });

  if (triggerOnReady) {
    safeTrigger();
  } else if (openSettingsOnReady) {
    openSettingsWindow();
  } else if (!initialConfig.onboardingCompleted) {
    openOnboardingWindow();
  }
}

app.setName("tux-select");
app.setPath("userData", path.join(app.getPath("appData"), "tux-select", "electron"));

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // Keep daemon running in the system tray when overlay/settings windows close.
  app.on("window-all-closed", () => {});

  void app.whenReady().then(() => {
    void startDaemon().catch((error) => {
      console.error("[tux-select] Fatal startup error:", error);
      app.exit(1);
    });
  });
}
