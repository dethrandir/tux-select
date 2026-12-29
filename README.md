# Tux Select

A desktop AI overlay for Linux and Windows built on top of [OpenCode](https://opencode.ai). Trigger a global shortcut, drag over anything on screen (or start typing directly), and talk to your OpenCode agent inside a compact floating widget without leaving the window you are working in.

## How It Works

Tux Select runs as a background tray daemon (`tux-select`) and connects to your local OpenCode service.

- **`Super+X` (Linux) / `Alt+X` (Windows)** — Freeze the active monitor and drag a region. Tux Select crops the selection, runs a quick read-only summary with a suggested follow-up prompt, and opens a compact floating widget.
- **Type immediately** — Start typing while the selection overlay is open to skip capture and ask a text question directly.
- **Add another screenshot** — Press the shortcut again while the widget is already open to capture another region and attach it to the next message in the same session. Press `Esc` during capture to return to the widget without closing the session.
- **`Tab`** — Accept the suggested prompt in the input bar.
- **`Esc`** — Cancel active voice recording or close the widget (and interrupt an in-flight turn).
- **Handoff** — Click the terminal icon next to the input box to open the current session directly in OpenCode CLI (in your terminal) or OpenCode Desktop and dismiss the widget.

## Requirements

- **OS:** Linux (Wayland or X11) or Windows 10/11
- **Node.js:** 22+
- **OpenCode:** installed and authenticated:

```bash
opencode --version
opencode auth login
```

## Installation

Install globally from npm:

```bash
npm install -g tux-select
```

Global installation enables autostart on login (`tux-select autostart disable` turns it off) and registers the XDG `.desktop` entry on Linux.

To build and link from source:

```bash
git clone https://github.com/dethrandir/tux-select.git
cd tux-select
npm install
npm run build
npm link
```

Check your environment, daemon status, and OpenCode connection:

```bash
tux-select doctor
```

## CLI

| Command | Description |
| --- | --- |
| `tux-select` / `tux-select start` | Start the background tray daemon (no-op if already running) |
| `tux-select start --foreground` | Run the daemon attached to the current terminal |
| `tux-select trigger` | Trigger capture (or attach a screenshot if the widget is open) |
| `tux-select settings` | Open the settings window |
| `tux-select autostart enable` | Enable autostart on login |
| `tux-select autostart disable` | Disable autostart on login |
| `tux-select doctor` | Print environment, daemon, autostart, and OpenCode diagnostics |

Daemon logs are written to `~/.local/state/tux-select/daemon.log` on Linux and `%LOCALAPPDATA%\tux-select\daemon.log` on Windows.

## Platform Notes

### Windows 10 / 11

- **Default shortcut:** `Alt+X` (chosen instead of `Win+X`, which Windows reserves for the Start quick-link menu). Configurable in Settings.
- **Window behavior:** Captures the active monitor directly, positions the compact floating widget right beside your selection, stays always-on-top natively, and passes clicks/scrolling outside the widget straight through to other apps.
- **Autostart & IPC:** Uses `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (launching Electron directly with no console flash) and a per-user Named Pipe (`\\.\pipe\tux-select-<user>`).
- **Handoff:** Detects OpenCode CLI/Desktop and launches sessions in Windows Terminal (`wt.exe`), PowerShell (`pwsh` / `powershell`), or Command Prompt (`cmd.exe`).

### Linux Global Shortcuts

On desktops that expose `org.freedesktop.portal.GlobalShortcuts` (KDE Plasma 6, GNOME 48+, Hyprland with `xdg-desktop-portal-hyprland`), Tux Select binds `Super+X` directly over D-Bus.

On compositors without the GlobalShortcuts portal (such as Sway or i3), bind `tux-select trigger` in your compositor config:

```text
# Sway / i3 (~/.config/sway/config or ~/.config/i3/config)
bindsym $mod+x exec tux-select trigger
```

```text
# Hyprland (~/.config/hypr/hyprland.conf)
bind = SUPER, X, exec, tux-select trigger
```

### Linux Always-on-Top Floating Widget

- **KDE Plasma 6 (Wayland):** Keeps the floating widget above other windows via a lightweight runtime KWin script loaded while the daemon is running.
- **Hyprland / Sway / X11:** Pins or marks the floating widget above other windows automatically.
- **GNOME (Wayland):** Mutter does not allow client applications to request always-on-top on Wayland; you can still pin the widget manually from GNOME's window menu (`Alt+Space` -> Always on Top).

On KDE Plasma Wayland sessions with XWayland available, Tux Select uses XWayland for its windows to avoid Electron losing its native Wayland connection during selection. Global shortcuts and screen capture still use the Wayland session's portals. Set `TUX_SELECT_OZONE_PLATFORM=wayland` before launching Tux Select to use native Wayland windows. The Linux login launcher restarts the daemon after unexpected exits, with a limit on repeated failures.

### Ubuntu 24.04+ / AppArmor

On Ubuntu systems with `kernel.apparmor_restrict_unprivileged_userns=1`, Tux Select detects the restriction and launches its local Electron UI with `--no-sandbox` automatically so `npm install -g tux-select` works without root setup.

If you prefer keeping Chromium's userns sandbox enabled, install an AppArmor profile for your Electron binary at `/etc/apparmor.d/tux-select` and reload it with `sudo apparmor_parser -r /etc/apparmor.d/tux-select`:

```apparmor
abi <abi/4.0>,
include <tunables/global>

profile "tux-select" "/path/to/node_modules/electron/dist/electron" flags=(unconfined) {
  userns,
  include if exists <local/tux-select>
}
```

## Voice Input (Optional)

Voice transcription works with any OpenAI-compatible `/audio/transcriptions` endpoint (cloud or local Whisper). Configure the base URL, model, and optional API key in **Settings -> Voice**. API keys are stored in the OS keyring (`secret-tool` / Electron `safeStorage` DPAPI), never in plain-text config.

## Project Structure

```text
tux-select/
├── apps/
│   └── desktop/          # Electron daemon, tray, preload, overlay controller, CLI
└── packages/
    ├── core/             # Config schema/store, OpenCode v2 bridge, i18n, voice, handoff
    ├── platform-linux/   # OS env detection, D-Bus portals, IPC (Unix socket / Named Pipe), autostart, capture
    └── ui/               # React + Vite overlay, floating widget, settings, onboarding
```

## License

GPL-3.0-or-later. See [LICENSE](./LICENSE).

## Author

Bekir Efe Öztürk ([@dethrandir](https://github.com/dethrandir)) — `efeoztrk23@proton.me`
