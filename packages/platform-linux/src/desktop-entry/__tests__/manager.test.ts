import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APP_DESKTOP_ID,
  ensureDesktopEntry,
  isAutostartEnabled,
  setAutostart,
} from "../manager.js";

describe("desktop-entry manager", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "tux-select-desktop-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("uses the reverse-DNS desktop ID dev.dethrandir.TuxSelect", () => {
    expect(APP_DESKTOP_ID).toBe("dev.dethrandir.TuxSelect");
  });

  it("writes a valid freedesktop .desktop entry under dataHome/applications", async () => {
    const dataHome = join(tempDir, "data");
    const writtenPath = await ensureDesktopEntry("/usr/bin/tux-select", {
      dataHome,
      iconPath: "/opt/tux-select/assets/icon.png",
    });

    expect(writtenPath).toBe(
      join(dataHome, "applications", `${APP_DESKTOP_ID}.desktop`),
    );

    const content = await readFile(writtenPath, "utf8");
    const lines = content.split("\n");
    expect(lines[0]).toBe("[Desktop Entry]");
    expect(lines).toContain("Type=Application");
    expect(lines).toContain("Name=Tux Select");
    expect(lines).toContain("Icon=/opt/tux-select/assets/icon.png");
    expect(lines).toContain(`StartupWMClass=${APP_DESKTOP_ID}`);
    expect(lines).toContain("Exec=/usr/bin/tux-select start");
    expect(lines).toContain("Terminal=false");
  });

  it("quotes execPath safely when it contains spaces or special characters", async () => {
    const dataHome = join(tempDir, "data");

    const spacePath = await ensureDesktopEntry(
      "/opt/My Apps/Tux Select/tux-select",
      { dataHome },
    );
    const spaceContent = await readFile(spacePath, "utf8");
    expect(spaceContent).toContain(
      'Exec="/opt/My Apps/Tux Select/tux-select" start',
    );

    const specialPath = await ensureDesktopEntry(
      '/opt/app "v2"/$bin/tux-select',
      { dataHome },
    );
    const specialContent = await readFile(specialPath, "utf8");
    expect(specialContent).toContain(
      'Exec="/opt/app \\"v2\\"/\\$bin/tux-select" start',
    );
  });

  it("resolves XDG directories from env or homeDir fallbacks", async () => {
    const homeDir = join(tempDir, "home");
    const desktopPath = await ensureDesktopEntry("/usr/local/bin/tux-select", {
      homeDir,
      env: {},
    });

    expect(desktopPath).toBe(
      join(
        homeDir,
        ".local",
        "share",
        "applications",
        `${APP_DESKTOP_ID}.desktop`,
      ),
    );

    const enabled = await setAutostart(true, "/usr/local/bin/tux-select", {
      homeDir,
      env: {},
    });
    expect(enabled).toBe(true);

    const autostartStat = await stat(
      join(homeDir, ".config", "autostart", `${APP_DESKTOP_ID}.desktop`),
    );
    expect(autostartStat.isFile()).toBe(true);
  });

  it("toggles autostart entry on and off cleanly", async () => {
    const configHome = join(tempDir, "config");
    const dirs = { configHome };
    const autostartPath = join(
      configHome,
      "autostart",
      `${APP_DESKTOP_ID}.desktop`,
    );

    expect(await isAutostartEnabled(dirs)).toBe(false);

    const enabled = await setAutostart(
      true,
      "/home/user/My Bin/tux-select",
      dirs,
    );
    expect(enabled).toBe(true);
    expect(await isAutostartEnabled(dirs)).toBe(true);

    const content = await readFile(autostartPath, "utf8");
    expect(content).toContain("[Desktop Entry]");
    expect(content).toContain("Type=Application");
    expect(content).toContain("Name=Tux Select");
    expect(content).toContain(`StartupWMClass=${APP_DESKTOP_ID}`);
    expect(content).toContain('Exec="/home/user/My Bin/tux-select" start --supervised\n');
    expect(content).toContain("Terminal=false");

    const disabled = await setAutostart(false, "", dirs);
    expect(disabled).toBe(false);
    expect(await isAutostartEnabled(dirs)).toBe(false);

    await expect(stat(autostartPath)).rejects.toThrow();
    // Disabling again when already absent should be idempotent.
    expect(await setAutostart(false, "", dirs)).toBe(false);
  });

  it("reports autostart disabled when Hidden=true or X-GNOME-Autostart-enabled=false", async () => {
    const configHome = join(tempDir, "config");
    const autostartDir = join(configHome, "autostart");
    const autostartPath = join(autostartDir, `${APP_DESKTOP_ID}.desktop`);
    await mkdir(autostartDir, { recursive: true });

    await writeFile(
      autostartPath,
      "[Desktop Entry]\nType=Application\nName=Tux Select\nHidden=true\n",
      "utf8",
    );
    expect(await isAutostartEnabled({ configHome })).toBe(false);

    await writeFile(
      autostartPath,
      "[Desktop Entry]\nType=Application\nName=Tux Select\nX-GNOME-Autostart-enabled=false\n",
      "utf8",
    );
    expect(await isAutostartEnabled({ configHome })).toBe(false);
  });

  it("rejects empty or multiline execPath when writing desktop entries", async () => {
    const dataHome = join(tempDir, "data");
    await expect(ensureDesktopEntry("   ", { dataHome })).rejects.toThrow();
    await expect(
      setAutostart(true, "/usr/bin/tux\nExec=evil", { configHome: dataHome }),
    ).rejects.toThrow();
  });
});
