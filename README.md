# Tux Select

A lightweight Linux desktop AI overlay powered by **OpenCode** — select any region of your screen or start typing right away to inspect code, terminal errors, logs, and UI in a floating glassmorphic assistant.

Developed by **Bekir Efe Öztürk** · GitHub: [@dethrandir](https://github.com/dethrandir) · Email: `efeoztrk23@proton.me`

---

## ✨ Features

- **Single-Shortcut Workflow (`Super+X`):** One ergonomic 2-key global shortcut handles everything:
  - **Drag to select:** Instantly freezes your screen for crisp region selection, then runs a fast read-only visual triage with a one-press `Tab` ghost suggestion.
  - **Type to skip:** Start typing right after triggering to dismiss the overlay and ask a text question immediately.
- **Live OpenCode Agent & Permissions:** Streams responses, shows live thinking/tool/skill activity, and lets you approve or deny tool permissions inline.
- **One-Click OpenCode Handoff:** Hand the active session directly off to **OpenCode CLI** (in your terminal) or **OpenCode Desktop** to continue full-workspace work.
- **Optional Voice Input:** OpenAI-compatible Speech-to-Text (`whisper-1` or local Whisper endpoints) with optional auto-listen right after region selection and keyring API key storage (`secret-tool` / `safeStorage`).
- **Native Linux Tray & Wayland Support:** Runs as a lightweight system tray daemon with localized menus (English & Turkish), click-through floating cards (`wl_surface.set_input_region` / XShape), and `dark` / `light` / `system` themes.

---

## 📦 Prerequisites

- **Node.js** `>= 22.0.0`
- **OpenCode** installed and authenticated:
  ```bash
  # Verify OpenCode is installed and authenticated
  opencode --version
  opencode auth login
  ```
- **Linux Desktop:** Wayland (KDE Plasma 6, GNOME, Hyprland, Sway, COSMIC) or X11.

---

## 🛠️ Installation

Install globally via npm (automatically registers the desktop entry and enables XDG autostart on login; disable anytime with `tux-select autostart disable`):

```bash
npm install -g tux-select
```

Or run from source in this repository:

```bash
git clone https://github.com/dethrandir/tux-select.git
cd tux-select
npm install
npm run build
npm link
```

Verify your environment, portals, desktop entry, and OpenCode connection:

```bash
tux-select doctor
```

---

## 🚀 Usage & CLI Commands

Start the background tray daemon:

```bash
tux-select start
```

All CLI subcommands:

| Command | Description |
| --- | --- |
| `tux-select` / `tux-select start` | Start the background tray daemon (no-op if already running) |
| `tux-select trigger` | Open the selection overlay (starts daemon automatically if needed) |
| `tux-select settings` | Open the Settings window |
| `tux-select autostart enable` | Enable XDG autostart on login |
| `tux-select autostart disable` | Disable XDG autostart on login |
| `tux-select doctor` | Print environment, XDG portal, `.desktop`, and OpenCode diagnostics |

### Inside the Overlay

- **Drag** a region → visual triage + floating chat widget
- **Type** immediately → skip capture and ask a text question
- **`Tab`** → accept the suggested follow-up prompt
- **`Esc`** → cancel voice recording or dismiss the widget (and interrupt the active turn)
- **Terminal icon** → hand off the conversation to OpenCode CLI or OpenCode Desktop

---

## ⌨️ Wayland Compositor Shortcuts (Sway / i3 / Hyprland)

On desktops with `org.freedesktop.portal.GlobalShortcuts` (such as KDE Plasma 6 and recent GNOME/Hyprland setups), Tux Select registers its global shortcut automatically.

If your compositor does not expose the GlobalShortcuts portal (e.g. **Sway**, **i3**, or minimal Wayland sessions), bind `tux-select trigger` in your compositor config:

```text
# Sway / i3 (~/.config/sway/config or ~/.config/i3/config)
bindsym $mod+x exec tux-select trigger
```

```text
# Hyprland (~/.config/hypr/hyprland.conf)
bind = SUPER, X, exec, tux-select trigger
```

Run `tux-select doctor` at any time to see whether `GlobalShortcuts` is available in your session.

---

## 🛡️ Ubuntu 24.04+ / AppArmor & Troubleshooting

On Ubuntu 24.04+/26.04 with `kernel.apparmor_restrict_unprivileged_userns=1`, `tux-select` automatically detects the restriction and passes `--no-sandbox` when launching its local-only Electron UI (so `npm install -g tux-select` works out of the box without root).

If you prefer keeping Chromium's OS userns sandbox enabled, install an AppArmor profile for your Electron binary at `/etc/apparmor.d/tux-select` (and load it with `sudo apparmor_parser -r /etc/apparmor.d/tux-select`):

```apparmor
abi <abi/4.0>,
include <tunables/global>

profile "tux-select" "/path/to/node_modules/electron/dist/electron" flags=(unconfined) {
  userns,
  include if exists <local/tux-select>
}
```

Background daemon logs are written to `~/.local/state/tux-select/daemon.log`, or run `tux-select start --foreground` for live terminal output.

---

## 📁 Project Structure

```text
tux-select/
├── apps/
│   └── desktop/          # Electron main daemon, tray, preload, overlay controller & CLI
├── packages/
│   ├── core/             # Config store, OpenCode v2 bridge, i18n, voice & handoff
│   ├── platform-linux/   # Env/portal detection, XDG desktop entries, IPC socket, capture, shape sync
│   └── ui/               # React + Vite glassmorphic overlay, settings & onboarding UI
├── package.json
└── vitest.config.ts
```

---

## 📄 License

Licensed under the **GNU General Public License v3.0**. See [LICENSE](./LICENSE) for details.

---

## 👤 Author

**Bekir Efe Öztürk**
GitHub: [@dethrandir](https://github.com/dethrandir) · Email: `efeoztrk23@proton.me`
