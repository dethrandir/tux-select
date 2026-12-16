# Tux Select v2 — Design Specification

**Date:** 2026-12-17  
**Status:** Approved (2026-12-17)  
**Repository:** `dethrandir/tux-select`

---

## 1. Intent & Why

The original `tux-select` (v1) is a single-shot Python script tightly coupled to KDE (`spectacle`, `kdialog`/`zenity`), hardcoded to Google Gemini `2.5-flash`, restricted to plain ASCII text output, and requiring users to manually configure three separate desktop shortcuts.

**Tux Select v2** is a complete ground-up rewrite into a modern, modular, TypeScript-based Linux desktop AI overlay powered by **OpenCode v2**. Instead of spawning heavy blocking dialogs or reinventing LLM provider/auth/agent plumbing, `tux-select` runs lightly in the system tray, listens for a single global shortcut, lets the user capture a screen region (or skip straight to typing), renders a cute, translucent, always-on-top floating bubble widget right next to the selection without blocking clicks on the rest of the desktop, and seamlessly hands off any conversation into OpenCode CLI or Desktop when deeper agent work is needed.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **OpenCode-first backend:** Use `@opencode/client` (`@opencode/client/service`) to connect to the user's shared local `opencode` background service (auto-starting it via `Service.ensure()` if not running). Inherit OpenCode's providers, models, credentials/auth, skills, MCP servers, and session storage without duplication.
- **Seamless session handoff:** Because sessions live in OpenCode's shared service, clicking the handoff button opens the exact `sessionId` in OpenCode CLI or OpenCode Desktop (auto-detected, prompted during onboarding if both exist, configurable in settings) and dismisses the floating widget.
- **Unified single-shortcut interaction:**
  - Press one global shortcut → minimal, non-intrusive selection overlay appears on the active monitor.
  - **Drag with mouse** → crops the selected region, unfreezes the desktop immediately, and morphs smoothly into a floating widget beside the selection; agent produces a brief 1–2 sentence context summary plus a faded **ghost question suggestion** inside the input (`Tab` to accept, or type your own).
  - **Start typing letters immediately** → skips screen capture/selection, unfreezes immediately, and smoothly opens the floating prompt input with those characters already entered.
  - **`Esc`** → exits cleanly.
- **Non-blocking always-on-top floating UX:** While the agent is working or displaying an answer, the floating widget stays pinned on top of other windows, **and clicks outside the widget pass straight through to the desktop underneath** so the user can keep scrolling, reading, or working freely.
- **Cute, minimal, alive UI:** Stacked translucent message bubbles (not a clunky dialog box with explanatory chrome), smooth open/morph animations, and rich real-time agent activity feedback (thinking, tool execution, skill loading, streaming) with refined motion animations.
- **Voice input (extensible):** Microphone button beside the prompt input plus an optional *"Auto-listen after selection"* setting (select-and-speak with silence auto-stop). v2.0 integrates any OpenAI-compatible Speech-to-Text endpoint (cloud or user's own local Whisper server) behind a clean `SttProvider` interface so built-in local model download/inference can be added later without architectural changes.
- **Extensible i18n & strict language precedence:** Built-in English (`en`) and Turkish (`tr`) dictionary-based UI localization designed for easy community language additions, paired with a strict 3-tier AI response language precedence: **User's typed/spoken language > App configured language > OS system locale**.
- **Broad Linux compatibility (~90%+ desktops):** Native support for Wayland (KDE Plasma 6, GNOME, Hyprland, Sway, Cosmic, wlroots) and X11 (i3, XFCE, Cinnamon, MATE, KDE/GNOME X11) without depending on `spectacle`, `kdialog`, or `zenity`. Active/focused monitor scope in v2.0, with architecture kept clean for multi-monitor expansion later.
- **Modular TypeScript architecture:** Clean workspace packages (`core`, `platform-linux`, `ui`, `desktop`) with clear boundaries so modules are independently testable, maintainable, and reusable.
- **One-command distribution:** Installable via `npm install -g tux-select` with zero system C/GTK dev library compilation required, plus clean CLI lifecycle helpers (`start`, `trigger`, `settings`, `autostart`, `doctor`).

### Non-Goals (v2.0)
- Bundling or downloading local Whisper STT models / running local STT inference (deferred to a future release via the modular `SttProvider` contract).
- Multi-monitor simultaneous cross-screen selection overlays on Wayland (v2.0 targets the active/focused monitor cleanly; multi-monitor capture/window pools are deferred).
- Embedding the OpenCode server in-process via `@opencode/sdk`.
- Windows or macOS support (Linux-first design; cross-platform abstractions should not compromise Linux Wayland fidelity).
- Replacing OpenCode CLI/Desktop for multi-file coding workflows (Tux Select is the fast on-screen entry point; complex tasks hand off to OpenCode).

### Anti-Goals (Failure Conditions Even If Technically Working)
- **Blocking desktop interaction:** A transparent overlay that traps clicks outside the floating card while waiting for the agent.
- **Permanent screen-sharing privacy badge:** Leaving a PipeWire `ScreenCast` stream open all day while idle in the tray so KDE/GNOME permanently displays a "Screen is being shared" indicator.
- **Per-capture OS dialog fatigue:** Forcing the user through a system screen-share picker on every single shortcut invocation.
- **Clunky dialog chrome:** Static modal dialogs, explanatory filler paragraphs, raw unformatted plain text, or dead spinners that hide what the agent is doing.
- **Distro library fragility:** Requiring users to manually install `gtk4-layer-shell` or specific `webkitgtk` versions before `npm install -g` can run.
- **Manual DE shortcut setup as the primary path:** Requiring the user to configure 3 separate OS shortcuts (CLI trigger remains only as a clean fallback for WMs without `GlobalShortcuts` portal).

---

## 3. Technical Constraints & Empirical Spike Findings

Before finalizing this design, a throwaway spike was executed on the target environment (**KDE Plasma 6 Wayland**, Node `v26.8.2`, Electron `45.8.0`, `opencode v2.5.1`). Key verified facts:

1. **OpenCode v2.5.1 Service Integration:**
   - `@opencode/client/service` (`Service.ensure()` + `Service.headers(endpoint)`) automatically discovers or launches the local `opencode` background service (verified live at `http://0.0.0.0:49374` with Basic Auth).
   - `@opencode/client` exposes typed `session`, `event`, `model`, `provider`, `agent`, `skill`, `credential`, `permission`, and `config` APIs, plus inline base64 PNG `FileAttachment` support (`source: { type: "inline" }`).
   - OpenCode CLI supports direct session continuation via `opencode --session <sessionId>`.
2. **Wayland Native vs. XWayland Behavior:**
   - **Native Ozone Wayland** (`--ozone-platform=wayland --enable-features=GlobalShortcutsPortal`) ran cleanly with zero GPU crashes, `GlobalShortcut` portal registration succeeded, `Tray` created cleanly, and **`win.setShape([cardRect])`** mapped directly to Wayland's `wl_surface.set_input_region`.
   - Live interactive testing confirmed: after region selection, calling `win.setShape([cardRect])` on a `workArea`-sized transparent `alwaysOnTop` frameless window allowed clicks outside the floating card to pass cleanly through to desktop applications underneath while keeping the floating card pinned on top and draggable (temporarily resetting shape during drag, then re-applying on mouseup).
   - Forcing X11/XWayland on a Wayland session caused a Mesa GBM GPU process crash (`exit_code=139`); therefore `tux-select` must use **native Wayland on Wayland sessions** and **native X11 on X11 sessions** (`--ozone-platform-hint=auto`).
3. **Wayland Desktop Portals & `.desktop` Identity:**
   - `org.freedesktop.portal.GlobalShortcuts` requires a valid `.desktop` file matching the app's reverse-DNS ID (`dev.dethrandir.TuxSelect.desktop`) installed in `~/.local/share/applications/` for reliable portal authorization across KDE, Hyprland, and GNOME.
   - `desktopCapturer` triggers a PipeWire `ScreenCast` picker (~5s human click) if a fresh capture session is opened per trigger. To eliminate per-trigger pickers on Wayland, the Linux capture module must support **persistent screen capture permissions** (persisting the XDG `ScreenCast` `restore_token` with `persist_mode = 2` via D-Bus / PipeWire, or `org.freedesktop.portal.Screenshot` with `interactive: false` where authorized, falling back to `desktopCapturer` only if portal capture is unavailable).
4. **GNOME Wayland Caveat:**
   - GNOME Mutter does not implement `wlr-layer-shell` and can occasionally delay `wl_pointer.leave` on rapid input-region toggles. The platform window controller handles this by avoiding per-`mousemove` `setShape` spam (updating shape only on card open, resize, and drag-end) and offering an optional small-window fallback mode in config if a specific compositor misbehaves.

---

## 4. Architectural Approaches Considered

| Approach | Summary | Tradeoffs |
|---|---|---|
| **A. 100% TypeScript + Electron (Selected)** | Modular TypeScript monorepo (`core`, `platform-linux`, `ui`, `desktop`). Uses Electron Ozone Wayland + `win.setShape()` input-region shaping on Wayland and native small positioned `alwaysOnTop` windows on X11. Built-in `GlobalShortcutsPortal`, PipeWire, Tray, Web Audio API. | **Pros:** 100% TypeScript, zero distro native library hell, true `npm install -g tux-select` across distros, consistent Chromium glassmorphism/animations/Nvidia stability, empirically verified on KDE Plasma 6 Wayland.<br>**Cons:** ~50–80 MB idle RAM (with renderer destroyed while idle), ~90 MB Electron download on install. |
| **B. Hybrid Rust (`gtk4-layer-shell` + WebKitGTK) + TypeScript** | Thin Rust native shell creates true `wlr-layer-shell` small surfaces anchored via `TOP\|LEFT` margins on KDE/Hyprland/Sway, embedding WebKitGTK for TS UI. | **Pros:** Purest Wayland `wlr-layer-shell` citizen, ~15–30 MB idle RAM, ~10 MB binary.<br>**Cons:** Introduces Rust + GTK4 C bindings; breaks self-contained `npm install -g` because `gtk4-layer-shell` and `webkitgtk-6.0` are not preinstalled on most distros; WebKitGTK Nvidia/Wayland transparency issues. |
| **C. Tauri v2 (Rejected)** | Rust/Tao shell + WebKitGTK + TS frontend. | **Rejected:** `tao` does not natively expose `wlr-layer-shell` pre-map hooks or partial `wl_surface` input-region shaping, combining the distribution/WebKitGTK drawbacks of B without its Wayland positioning benefit. |

**Decision:** **Approach A (100% TypeScript + Electron)** was selected by the user and validated via live KDE Wayland spike.

---

## 5. System Architecture (Modular Monorepo)

The repository is structured as an npm/pnpm TypeScript workspace with strict one-way dependencies so non-UI modules can be tested and reused independently:

```text
tux-select/
├── packages/
│   ├── core/                 # Pure TypeScript domain logic (zero Electron/DOM imports)
│   │   ├── opencode/         # Service.ensure(), session lifecycle, prompt+image, SSE event stream, structured context/suggestion parser
│   │   ├── config/           # Schema-validated XDG config store (~/.config/tux-select/config.json) + migrations
│   │   ├── i18n/             # Extensible locale dictionary loader (en, tr built-in) + 3-tier language resolver
│   │   ├── voice/            # SttProvider interface + OpenAI-compatible STT adapter (extensible for local Whisper later)
│   │   └── handoff/          # Detects installed OpenCode CLI / Desktop + launches target with sessionId
│   │
│   ├── platform-linux/       # Linux display/portal/OS adapters (clean interfaces, swappable backends)
│   │   ├── env/              # Wayland vs X11, DE/compositor detection (KDE, GNOME, Hyprland, Sway, etc.)
│   │   ├── capture/          # ScreenCaptureProvider: Wayland Portal/PipeWire (with restore_token) -> Screenshot portal -> X11/Electron fallback + PNG cropper
│   │   ├── shortcuts/        # GlobalShortcutProvider: Electron GlobalShortcutsPortal / X11 + Unix socket IPC trigger fallback
│   │   ├── overlay-window/   # Window positioning + setShape() input-region manager + multi-monitor & HiDPI coordinate mapping
│   │   └── desktop-entry/    # Installs/removes .desktop file (for Wayland portal identity) & XDG autostart entry
│   │
│   └── ui/                   # Pure frontend TypeScript UI (framework-agnostic build output consumed by Electron)
│       ├── overlay/          # Minimal selection marquee + type-to-skip listener
│       ├── widget/           # Floating stacked-bubble conversation card, ghost Tab suggestion, live agent activity indicator, mic button, handoff button
│       ├── settings/         # Floating minimal visual settings widget
│       └── onboarding/       # First-run lightweight setup (OpenCode check, CLI vs Desktop preference, one-time screen permission, shortcut)
│
└── apps/
    └── desktop/              # Electron main process, preload bridge, Tray daemon, single-instance lock, CLI entrypoint (`bin/tux-select`)
```

### Key Architectural Decisions

1. **Idle Memory Discipline & Singleton Widget Lifecycle *(includes builder calls)*:**
   - While idling in the system tray, **no renderer `BrowserWindow` stays open** (minimal idle footprint).
   - **Singleton active widget *(builder call)*:** One floating widget is active at a time. Re-triggering the global shortcut while a widget is already open cancels any active stream and starts a fresh selection cleanly.
   - **Dismiss & recall *(approved)*:** Closing the widget (`Esc` when focused or `×`) cleanly aborts any in-flight OpenCode turn (so background tokens/tools don't keep burning silently) and releases temporary screenshot buffers. Because the session lives in OpenCode's service, the **System Tray menu** exposes:
     - Trigger Selection / Ask
     - Reopen Last Session (in widget)
     - **Open Last Session in OpenCode** (direct handoff from tray without reopening the widget)
     - Settings (opens the floating visual config widget)
     - Quit
2. **OpenCode Connection, Workspace & Session Flow (`@opencode/client`):**
   - On daemon startup (and lazily before every interaction if disconnected), call `Service.ensure()` from `@opencode/client/service` to connect to the running OpenCode background service or launch it if stopped.
   - **Workspace directory *(builder call)*:** Sessions are created in a configurable default working directory (defaulting to `$HOME`, avoiding fragile compositor-specific active-window CWD scraping on Wayland) so global OpenCode skills/config/MCPs load consistently and handoff opens OpenCode in the exact same workspace.
   - **Language & System Program Prompt (3-tier override):**
     - The first prompt sent to OpenCode includes a concise internal program instruction specifying the response language (`appLanguage` or fallback `systemLocale`) and concise formatting rules, **explicitly instructing the agent that the user's own typed or spoken language always overrides it**:
       `User's spoken/typed language > App configured language > OS system locale`.
   - **Region Selected Flow (Initial Triage Turn):**
     - Crop the captured active-monitor PNG to the user's selected rectangle `(x, y, w, h)` (accounting for monitor `scaleFactor`).
     - Create a new OpenCode session (`client.session.create({ title: "Tux Select — ..." })`) using the configured default model/agent.
     - Subscribe to `client.event.subscribe()` filtered to this `sessionId` for live activity states (`thinking`, `tool:<name>`, `skill:<name>`, `streaming`, `permission.asked`, `idle`, `error`).
     - **Fast, direct read-only triage *(approved)*:** Unless `voice.autoListenAfterSelection` is active (see #4), the automatic initial triage turn runs without mutating tools enabled (pure visual analysis + ghost suggestion), instructed to stay direct and concise with minimal reasoning overhead (respecting whatever model / reasoning variant the user explicitly chooses in Settings) so it never over-checks or pops unprompted `Allow / Deny` permission prompts before the user has asked anything.
     - Send the cropped PNG as an inline `FileAttachment` (`mime: "image/png"`, `source: { type: "inline" }`) requesting:
       1. A natural 1–2 sentence summary of what is visible on screen.
       2. One crisp, context-aware suggested follow-up question for the ghost input placeholder (e.g., *"Bu hatanın sebebi nedir?"*, *"Bu fonksiyonu açıklar mısın?"*).
     - Display the 1–2 sentence context in the top floating bubble (alongside a compact, non-intrusive thumbnail chip of the cropped area) and place the suggested question as faded ghost text inside the input box (`Tab` accepts it into the input; `Enter` sends).
   - **Follow-Up & Type-to-Skip Flow:**
     - User asks via typed text, accepted `Tab` suggestion, or transcribed voice.
     - Turn 2+ (and direct type-to-skip / voice-first Turn 1) uses the user's normal configured OpenCode agent with full tools/skills enabled.
     - OpenCode streams the answer directly into a new stacked bubble in the widget, rendering clean Markdown with one-click copy on code blocks and on the full answer.
     - Users can continue multi-turn follow-ups inside the widget.
     - If OpenCode emits `permission.asked` for a tool call, show an inline compact **Allow / Deny** pill inside the widget (or let the user click Handoff to handle it in full OpenCode).
   - **Handoff to OpenCode:**
     - Small icon button beside the input box (localized tooltip: *"Open in OpenCode"* / *"OpenCode'da aç"*).
     - Clicking it launches the resolved OpenCode target with the active `sessionId`:
       - **CLI target:** Opens the user's detected/configured terminal emulator executing `opencode --session <sessionId>` in the session's workspace directory.
       - **Desktop target:** Opens OpenCode Desktop targeting `<sessionId>` (via its CLI/URL scheme or desktop launcher; exact OpenCode Desktop deep-link/flag to be verified during implementation, with automatic fallback to CLI if Desktop doesn't accept a session argument).
     - Immediately dismisses the floating widget cleanly; the session continues seamlessly in OpenCode because both talk to the same background service.
3. **Screen Capture Pipeline (On-Demand, Zero Permanent Privacy Badge, Freeze Option):**
   - **Strict rule:** Never keep a persistent PipeWire `ScreenCast` stream open while idle in the tray (avoids KDE/GNOME permanent "Screen is being shared" indicator).
   - **Active monitor scope (v2.0):** Targets the currently focused/active monitor cleanly.
   - **Two capture timings sharing the same `ScreenCaptureProvider` (configurable via `capture.freezeOnTrigger`):**
     - **Mode 1 — Freeze during selection (`freezeOnTrigger: true`, default):** On shortcut press, grabs one on-demand frame of the active monitor (X11: ~15–30 ms native grab; Wayland: silent `org.freedesktop.portal.Screenshot` with `interactive: false` or on-demand `ScreenCast` with saved `restore_token` — NO permanent privacy badge), displays that frozen frame *only* while dragging so hover tooltips and transient menus stay intact, and **immediately removes the frozen backdrop** on mouse-up or keypress! The desktop returns to 100% live interactive state while the floating card shows the cropped region cleanly as a compact thumbnail chip (never leaving a frozen patch stuck on the desktop).
     - **Mode 2 — Instant live overlay (`freezeOnTrigger: false`):** Opens the transparent selection overlay immediately (`<50 ms`) over the live desktop and triggers the on-demand capture *only* after mouse-up (zero capture performed on type-to-skip).
   - **Fallback:** If Wayland silent capture / saved `restore_token` is revoked or unavailable, cleanly prompt once via the portal and save/rotate the new token. No external CLI tools (`spectacle`, `grim`, `scrot`) are required.
4. **Voice Input (`packages/core/voice`):**
   - Widget includes a compact **microphone toggle button** next to the prompt input (click-to-toggle or hold-to-talk).
   - **Voice-first flow when `voice.autoListenAfterSelection` is enabled (default `false`):**
     - Completing a screen selection **defers/skips** the automatic triage summary turn and starts listening immediately.
     - Audio capture includes simple energy-based **silence auto-stop (VAD)** (plus manual stop button / `Enter` to send early, `Esc` to cancel).
     - On speech completion, transcribes audio via `SttProvider` and sends **screenshot + transcribed question directly as Turn 1** to OpenCode.
     - If no speech is detected or the user cancels voice recording, gracefully falls back to the normal initial triage + ghost suggestion flow.
   - **Manual mic button flow (when `autoListenAfterSelection` is off):** Clicking the mic records, stops on silence or second click, and populates/submits into the active conversation.
   - Audio is recorded in the renderer via Web Audio / `MediaRecorder` (WebM/Opus or WAV), sent to the main process, and transcribed through `SttProvider.transcribe(audioBuffer, { language })`.
   - Built-in v2.0 provider: **`OpenAiCompatibleSttProvider`** (`POST {baseUrl}/audio/transcriptions` with `multipart/form-data`, configurable `baseUrl`, `apiKey`, `model` — works with OpenAI Whisper API, Groq Whisper, or a user's own local `whisper.cpp` / `faster-whisper` server).
   - If the user presses the mic button before configuring an STT endpoint, the widget shows a compact inline prompt linking directly to Voice settings.
5. **Global Shortcuts & IPC Fallback:**
   - Primary: Electron `globalShortcut` (routes through `org.freedesktop.portal.GlobalShortcuts` on Wayland when `.desktop` identity is installed, and native X11 grab on X11). Default shortcut: `Alt+Shift+Space` (configurable).
   - Secondary (always active): Local Unix domain socket (`$XDG_RUNTIME_DIR/tux-select.sock`). Running `tux-select trigger` signals the running tray daemon instantly — giving Sway/i3/custom WM users a 1-line bind fallback (`bindsym $mod+Shift+s exec tux-select trigger`) with zero extra startup latency.
6. **i18n, Configuration, First-Run Onboarding & Visual Settings Widget:**
   - **i18n (`packages/core/i18n`):** All UI chrome (tray menu, settings, onboarding, tooltips, live activity phases like *"Thinking…"* / *"Düşünüyor…"*) reads from typed JSON/TS locale dictionaries (`en`, `tr` built-in; adding a new language only requires adding one locale file). Synced between main process (tray/notifications) and renderer.
   - Config stored at `~/.config/tux-select/config.json` (respecting `$XDG_CONFIG_HOME`), validated with a strict schema (e.g. Zod).
   - **Settings exposed in the floating visual Settings widget** (opened from Tray menu or `tux-select settings`):
     - **OpenCode:** Connection status indicator (`Connected` / `Starting` / `Not installed`), default model selector (live from `client.model.list()`), default agent selector, default workspace directory (`$HOME` default), auth/provider status overview (from `client.provider.list()` / `client.credential.list()`), and preferred handoff target (`Auto` / `OpenCode CLI` / `OpenCode Desktop` + optional terminal emulator override).
     - **Capture & Shortcuts:** Global trigger shortcut, *"Freeze screen during selection"* toggle (`freezeOnTrigger`, default `true`), autostart on login toggle (`~/.config/autostart/dev.dethrandir.TuxSelect.desktop`).
     - **Appearance & Language:** UI & default AI language (`Auto` / `English` / `Türkçe` / future locales), theme (`System` / `Dark` / `Light`), glass opacity / blur level.
     - **Voice (STT):** Enable toggle, *Auto-listen after selection* toggle, OpenAI-compatible Base URL, API Key (stored via Electron `safeStorage` / system keyring when available), Model name.
   - **First-Run Onboarding** (compact floating card shown only on first launch):
     1. Verifies `opencode` is installed & starts/connects to `opencode service` (shows clear install hint if missing).
     2. If both OpenCode CLI and Desktop are detected, asks which one to use by default for session handoff.
     3. Registers `.desktop` entry and walks through the one-time Wayland screen capture / global shortcut permission grant if on Wayland.

---

## 6. UI & Visual Direction

- **Aesthetic & anti-slop discipline:** Translucent dark/light frosted glass floating cards, ultra-clean typography, crisp 1px subtle borders, soft elevated shadows, zero heavy window chrome. Strictly **anti-slop**: zero explanatory filler text, zero redundant headings/subtitles, zero SaaS dashboard clutter — every visible pixel earns its place.
- **Stacked floating bubbles:** Rather than a monolithic framed box, the context summary, user messages, and AI responses appear as sleek, vertically stacked floating bubbles anchored cleanly near the selected region (automatically clamped inside the active monitor's bounds so it never clips off-screen).
- **Motion & tactile feedback:**
  - Selection marquee: subtle translucent tint (not a harsh blacked-out screen), smooth rounded corner highlight around the selected region.
  - Transition: smooth spring/scale+fade morph from the selection corner into the floating widget (or instant spring pop at cursor when typing skips selection).
  - Live agent activity: animated bouncing dots / soft shimmer pill displaying exact OpenCode phase (*Düşünüyor…*, *Araç çalıştırıyor: …*, *Skill yükleniyor…*, *Yanıt yazıyor…*).
  - Ghost suggestion: muted translucent inline text inside the input with a tiny subtle `Tab` badge; pressing `Tab` smoothly fills the input.
- **Drag & Click-Through:**
  - Subtle top grip/header lets the user reposition the floating widget anywhere on screen; `setShape()` updates dynamically on resize and drag completion so the rest of the screen stays 100% interactive.
  - Clicking outside the widget does **not** block the underlying desktop; closing is explicit via `Esc` (when focused) or the subtle `×` button (builder call: optional *"Auto-dismiss on blur"* toggle can also be considered, defaulting to **off** so the user can keep reading while clicking behind it!).

---

## 7. Distribution & CLI Ergonomics

- **Primary install (documented in README):**
  ```bash
  npm install -g tux-select
  ```
- **Global CLI (`tux-select`):**
  - `tux-select` / `tux-select start` — Launches the tray daemon (single-instance locked; if already running, notifies/no-ops cleanly) and installs the user `.desktop` file on first run.
  - `tux-select trigger` — Sends IPC trigger over `$XDG_RUNTIME_DIR/tux-select.sock` (starts daemon if not running, then triggers overlay).
  - `tux-select settings` — Opens the floating visual settings widget.
  - `tux-select autostart <enable|disable>` — Manages `~/.config/autostart/dev.dethrandir.TuxSelect.desktop`.
  - `tux-select doctor` — Prints diagnostics: session type (Wayland/X11), desktop/compositor, XDG portal availability, OpenCode service status, CLI/Desktop detection, `.desktop` file registration.
- **Future packaging readiness:** Keeping `apps/desktop` cleanly bundled with `electron-builder` compatibility allows adding GitHub Releases AppImage, `.deb`, and AUR packages later without touching the core architecture.

---

## 8. Explicitly Left to the Builder

The following implementation details are intentionally left to the implementation plan / builder:
- Choice of UI framework & styling library inside `packages/ui` (e.g., React + Vite + Tailwind CSS + Framer Motion vs SolidJS + CSS animations — choose what gives the cleanest bundle, smooth spring animations, and Markdown + syntax highlighting).
- Exact Electron IPC channel naming and typed preload contract.
- Exact structured prompt format used to request the 1–2 sentence context summary + single ghost question suggestion from OpenCode (e.g., delimited sections or JSON block parsed gracefully with fallback).
- PipeWire frame-capture helper implementation strategy inside `packages/platform-linux/capture` (e.g., D-Bus portal client + lightweight PipeWire/GStreamer/Chromium MediaStream integration — must respect the zero-native-compilation `npm install -g` goal!).
- Test framework setup (e.g., Vitest for `core` and `platform-linux` unit tests, mocked OpenCode client tests, and Electron integration/smoke tests).
- Exact icon assets for the system tray and `.desktop` file.
