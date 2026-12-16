# Tux Select v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `tux-select` from scratch as a modular, 100% TypeScript Linux desktop AI overlay powered by `@opencode/client` v2, featuring a minimal translucent selection/floating stacked-bubble UI with Wayland click-through (`setShape`), extensible i18n, voice STT, OpenCode CLI/Desktop handoff, and `npm install -g tux-select` distribution.

**Architecture:** Four-package npm TypeScript workspace (`packages/core`, `packages/platform-linux`, `packages/ui`, `apps/desktop`) with strict one-way dependencies so pure domain logic and Linux adapters are unit-tested in Node/Vitest independently of Electron. The Electron daemon idles in the system tray with zero open renderer windows, connects to the user's shared local OpenCode background service via `@opencode/client/service` (`Service.ensure()`), uses native Ozone Wayland (`--ozone-platform-hint=auto`, `--enable-features=GlobalShortcutsPortal`) with `win.setShape([cardRect])` for non-blocking always-on-top positioning on Wayland (and native small positioned windows on X11), and provides a Unix socket IPC fallback (`tux-select trigger`) for WMs without `GlobalShortcuts`.

**Tech Stack:** TypeScript 5.x (ESM), Node 22+, Electron 45+, `@opencode/client` `^2.5.1`, Zod 3, React 19 + Vite 6 + CSS Modules/Tokens + `marked` + `dompurify` (Markdown rendering), Vitest 3.

**Spec:** [docs/superpowers/specs/2026-12-17-tux-select-v2-design.md](../specs/2026-12-17-tux-select-v2-design.md)

---

## Global Constraints

- **100% TypeScript** across all packages; zero Rust/C native compilation dependencies so `npm install -g tux-select` works out of the box across Linux distros without distro-specific GTK/WebKit libraries.
- **OpenCode v2 client only:** Connect via `@opencode/client` (`v2.5.1+`) and `@opencode/client/service` (`Service.ensure()`); never embed `@opencode/sdk` in-process.
- **Native display backend:** Use `--ozone-platform-hint=auto` (native Wayland on Wayland sessions, native X11 on X11 sessions) and `--enable-features=GlobalShortcutsPortal`; never force XWayland on Wayland sessions (avoids Mesa GBM GPU crash verified in spike).
- **No permanent screen-sharing privacy badge:** Never keep a persistent PipeWire `ScreenCast` stream open while idling in the tray.
- **No external screenshot/dialog CLI dependencies:** Do not depend on `spectacle`, `kdialog`, `zenity`, `grim`, or `scrot`.
- **Active monitor scope (v2.0):** Selection overlay targets the currently focused/active monitor cleanly.
- **3-tier language precedence:** `User's typed/spoken language > App configured language > OS system locale`; built-in `en` and `tr` UI dictionaries structured for adding new locales via a single file.
- **Anti-slop UI discipline:** Translucent frosted floating stacked bubbles, cute spring micro-animations, zero explanatory filler text, zero redundant headings/subtitles, zero SaaS dashboard chrome.
- **Desktop identity:** Reverse-DNS app ID `dev.dethrandir.TuxSelect` and `.desktop` file `~/.local/share/applications/dev.dethrandir.TuxSelect.desktop`.

## Review Focus

1. **Accidental tiny drag (`<12px`) & edge/HiDPI clamping:** Clicking without dragging must not trigger capture or an OpenCode turn; selecting near monitor bottom-right on `scaleFactor: 2` must keep the widget inside `workArea` and crop valid physical pixel bounds (`Task 7`, `Task 8`).
2. **Non-JSON / malformed LLM triage output:** If the selected model ignores the structured triage format and outputs prose or fenced code, `parseTriageResponse` must return a clean 1–2 sentence summary and `suggestion: null` without throwing or leaking raw JSON syntax (`Task 3`).
3. **OpenCode unavailable / unauthenticated:** Missing `opencode` binary, failed `Service.ensure()`, or empty provider credentials must resolve into typed actionable states (`not_installed`, `service_error`, `no_auth`) rendered gracefully in widget, onboarding, and `tux-select doctor` (`Task 3`, `Task 10`, `Task 11`).
4. **Revoked Wayland `restore_token` & missing `GlobalShortcuts` portal:** A rejected `restore_token` must be cleared and re-acquired once without infinite retry loops; failed `globalShortcut.register()` (e.g., Sway/i3) must keep the daemon alive with `$XDG_RUNTIME_DIR/tux-select.sock` active (`Task 7`, `Task 11`).
5. **Mid-stream cancel / rapid re-trigger & silent/unconfigured voice:** Re-triggering or pressing `Esc` mid-stream must call `client.session.interrupt({ sessionID })` and discard late SSE deltas from the superseded session; unconfigured STT or pure silence in `autoListenAfterSelection` must route cleanly to Settings prompt or fallback triage without stalling (`Task 3`, `Task 4`, `Task 11`).

---

## File Structure Overview

```text
tux-select/
├── package.json                                 # npm workspaces + global bin "tux-select"
├── tsconfig.base.json
├── vitest.config.ts
├── packages/
│   ├── core/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── index.ts
│   │       ├── config/
│   │       │   ├── schema.ts                    # Zod AppConfig schema & defaults
│   │       │   └── store.ts                     # XDG config read/write/atomic save
│   │       ├── i18n/
│   │       │   ├── locales/en.ts                # English UI dictionary
│   │       │   ├── locales/tr.ts                # Turkish UI dictionary
│   │       │   └── index.ts                     # Dictionary registry, t(), 3-tier language resolver
│   │       ├── opencode/
│   │       │   ├── types.ts                     # ActivityState, TriageResult, WidgetMessage, ConnectionStatus
│   │       │   ├── prompts.ts                   # Triage & program prompt builders (3-tier lang)
│   │       │   ├── triage-parser.ts             # Resilient JSON + prose fallback parser
│   │       │   ├── event-mapper.ts              # OpenCode V2Event -> UI ActivityState / deltas
│   │       │   └── bridge.ts                    # OpenCodeBridge wrapping @opencode/client + Service.ensure()
│   │       ├── voice/
│   │       │   ├── types.ts                     # SttProvider interface & VoiceSessionState
│   │       │   ├── openai-provider.ts           # OpenAI-compatible /audio/transcriptions adapter
│   │       │   └── controller.ts                # Auto-listen + silence-fallback state machine
│   │       └── handoff/
│   │           ├── detector.ts                  # Detects opencode CLI, Desktop, terminal emulators
│   │           └── launcher.ts                  # Resolves auto/cli/desktop and spawns handoff
│   ├── platform-linux/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── index.ts
│   │       ├── env/detect.ts                    # Wayland/X11, DE/compositor, portal probe
│   │       ├── desktop-entry/manager.ts         # .desktop app entry & XDG autostart manager
│   │       ├── capture/
│   │       │   ├── types.ts                     # CaptureFrame, CropRect, Cropper, ScreenCaptureProvider
│   │       │   ├── crop.ts                      # HiDPI rect scaling + bounds validation + crop helper
│   │       │   └── provider.ts                  # Wayland Screenshot/ScreenCast portal + X11 fallback
│   │       ├── overlay-window/
│   │       │   ├── geometry.ts                  # Selection threshold + widget workArea clamping
│   │       │   └── shape-sync.ts                # Debounced/stateful setShape() controller
│   │       └── ipc/socket.ts                    # $XDG_RUNTIME_DIR/tux-select.sock server & client
│   └── ui/
│       ├── package.json
│       ├── tsconfig.json
│       ├── vite.config.ts
│       ├── index.html
│       └── src/
│           ├── main.tsx
│           ├── bridge.ts                        # Typed window.tuxSelect preload API declaration
│           ├── styles/tokens.css                # Dark/light frosted glass tokens & spring animations
│           ├── components/
│           │   ├── SelectionOverlay.tsx         # Frozen/live backdrop, marquee, type-to-skip, Esc
│           │   ├── ActivityPill.tsx             # Animated dots + localized OpenCode live phase
│           │   ├── MessageBubble.tsx            # Stacked bubble + safe Markdown + code/full copy
│           │   ├── PermissionPill.tsx           # Inline compact Allow/Deny for permission.asked
│           │   ├── PromptBar.tsx                # Ghost Tab suggestion, mic button (VAD), handoff button
│           │   ├── FloatingWidget.tsx           # Draggable stacked bubbles + ResizeObserver -> setShape
│           │   ├── SettingsWidget.tsx           # Compact floating visual settings card
│           │   └── OnboardingCard.tsx           # Compact first-run card (OpenCode, CLI/Desktop, portal)
│           └── hooks/useVoiceRecorder.ts        # MediaRecorder + Web Audio RMS silence VAD
└── apps/
    └── desktop/
        ├── package.json
        ├── tsconfig.json
        ├── bin/tux-select.mjs                   # Global CLI (start, trigger, settings, autostart, doctor)
        └── src/
            ├── main.ts                          # Electron bootstrap, single-instance lock, lifecycle
            ├── preload.ts                       # contextBridge typed IPC API
            ├── ipc-contracts.ts                 # Shared IPC channel names & payload types
            ├── secret-store.ts                  # safeStorage wrapper for STT API key
            ├── tray.ts                          # Localized Tray menu (Trigger, Reopen, Open in OpenCode, Settings, Quit)
            ├── shortcuts.ts                     # GlobalShortcut portal/X11 + socket trigger binding
            ├── overlay-controller.ts            # Coordinates capture -> selection -> widget -> OpenCode -> handoff
            └── doctor.ts                        # Diagnostics formatter for `tux-select doctor`
```

---

## Tasks

### Task 1: Monorepo Workspace & Tooling Bootstrap

**Files:**
- Remove legacy v1 files: `tux_select/`, `run_tux.sh`, `setup.sh`, `setup-tr.sh`, `uninstall.sh`, `uninstall-tr.sh`, `requirements.txt` (keep `LICENSE`, `docs/`, `.gitignore`)
- Create: `package.json`, `tsconfig.base.json`, `vitest.config.ts`, `.gitignore`
- Create workspace manifests: `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/index.ts`, `packages/platform-linux/package.json`, `packages/platform-linux/tsconfig.json`, `packages/platform-linux/src/index.ts`, `packages/ui/package.json`, `packages/ui/tsconfig.json`, `apps/desktop/package.json`, `apps/desktop/tsconfig.json`

**Interfaces:**
- Produces: npm workspace scripts `npm test`, `npm run typecheck`, `npm run build`, and workspace package names `@tux-select/core`, `@tux-select/platform-linux`, `@tux-select/ui`, `@tux-select/desktop`.

- [ ] **Step 1: Archive/remove v1 Python & bash files and update `.gitignore`**
  Remove `tux_select/`, `run_tux.sh`, `setup.sh`, `setup-tr.sh`, `uninstall.sh`, `uninstall-tr.sh`, `requirements.txt`, and `.venv/` if present; ensure `.gitignore` ignores `node_modules/`, `dist/`, `.venv/`, `*.tsbuildinfo`, `.vscode/`.
- [ ] **Step 2: Create root `package.json`, `tsconfig.base.json`, and `vitest.config.ts`**
  Root `package.json`: `"name": "tux-select"`, `"version": "2.0.0"`, `"type": "module"`, `"private": false`, `"bin": { "tux-select": "./apps/desktop/bin/tux-select.mjs" }`, `"files": ["apps/desktop/bin", "apps/desktop/dist", "apps/desktop/assets", "packages/core/dist", "packages/platform-linux/dist", "packages/ui/dist", "LICENSE", "README.md", "README_TR.md"]`, `"workspaces": ["packages/*", "apps/*"]`, `"engines": { "node": ">=22.0.0" }`, scripts for `build`, `typecheck`, `test`.
  `tsconfig.base.json`: strict TypeScript (`"target": "ES2023"`, `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`, `"strict": true`, `"noUncheckedIndexedAccess": true`, `"declaration": true`).
- [ ] **Step 3: Create minimal `package.json`, `tsconfig.json`, and placeholder `src/index.ts` in all 4 workspace packages**
  Install workspace dependencies: `typescript`, `vitest`, `zod`, `@opencode/client` (`^2.5.1`), `electron` (`^45.8.0`), `react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `marked`, `dompurify`, `@types/react`, `@types/react-dom`, `@types/dompurify`, `@types/node`.
- [ ] **Step 4: Verify workspace builds and Vitest runs**
  Run: `npm install && npm run typecheck && npx vitest run --passWithNoTests`
  Expected: Exit 0 with zero TypeScript errors.
- [ ] **Step 5: Commit**
  ```bash
  git add -A
  git commit -m "chore: bootstrap tux-select v2 TypeScript monorepo"
  ```

---

### Task 2: Core Config Store & Extensible i18n (`packages/core`)

**Files:**
- Create: `packages/core/src/config/schema.ts`
- Create: `packages/core/src/config/store.ts`
- Create: `packages/core/src/i18n/locales/en.ts`
- Create: `packages/core/src/i18n/locales/tr.ts`
- Create: `packages/core/src/i18n/index.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/config/__tests__/store.test.ts`
- Test: `packages/core/src/i18n/__tests__/i18n.test.ts`

**Interfaces:**
- Produces:
  - `AppConfigSchema`, `AppConfig`, `DEFAULT_CONFIG` (includes `version: 2`, `language: "auto" | string`, `shortcut: "Alt+Shift+Space"`, `autostart: false`, `onboardingCompleted: false`, `theme: { mode: "system" | "dark" | "light", glassOpacity: number }`, `capture: { freezeOnTrigger: true, restoreToken?: string }`, `opencode: { model?: { providerID: string; id: string; variant?: string }, agent?: string, workspaceDir: string, handoffTarget: "auto" | "cli" | "desktop", terminalCommand?: string }`, `voice: { enabled: boolean, autoListenAfterSelection: boolean, baseUrl: string, model: string, language?: string }`)
  - `ConfigStore`: `load(): Promise<AppConfig>`, `save(partial: DeepPartial<AppConfig>): Promise<AppConfig>`, `getPath(): string`
  - `LocaleCode`, `TranslationKey`, `registerLocale(code: string, dict: Partial<Record<TranslationKey, string>>): void`, `getAvailableLocales(): string[]`, `resolveAppLanguage(configuredLang: string, envLocale?: string): string`, `createTranslator(locale: string): (key: TranslationKey, vars?: Record<string, string>) => string`

- [ ] **Step 1: Write failing tests for `ConfigStore` and `i18n`**
  - `store.test.ts`:
    - `loads defaults when config file does not exist` (verifies `capture.freezeOnTrigger === true`, `shortcut === "Alt+Shift+Space"`, `opencode.handoffTarget === "auto"`, `voice.autoListenAfterSelection === false`).
    - `saves partial updates atomically and preserves untouched fields`.
    - `recovers cleanly to defaults when config JSON is corrupted` (backs up corrupt file to `.corrupt` instead of crashing).
  - `i18n.test.ts`:
    - `resolves auto language from LC_ALL/LANG (tr_TR.UTF-8 -> tr, de_DE.UTF-8 -> en fallback)`.
    - `explicit configured language overrides OS locale`.
    - `interpolates template variables (e.g., tool name) in en and tr`.
    - `supports registering a new community locale at runtime with en fallback for missing keys`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/core/src/config packages/core/src/i18n`
  Expected: FAIL (modules not found).
- [ ] **Step 3: Implement `schema.ts`, `store.ts`, `en.ts`, `tr.ts`, and `i18n/index.ts`**
  - `store.ts`: Respect `$XDG_CONFIG_HOME` (fallback `~/.config`), write atomically via temp file + `rename` with `0o600` permissions. Never store raw STT API key in `config.json` (key lives in `secret-store.ts`).
  - `en.ts` & `tr.ts`: Keep every string crisp, minimal, anti-slop (tray items, live activity states, button tooltips, settings labels, onboarding 3-step copy, concise errors).
- [ ] **Step 4: Run tests and verify pass**
  Run: `npx vitest run packages/core/src/config packages/core/src/i18n`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/core/src/config packages/core/src/i18n packages/core/src/index.ts
  git commit -m "feat(core): add XDG config store and extensible en/tr i18n"
  ```

---

### Task 3: OpenCode v2 Client Bridge, Event Mapper & Triage Parser (`packages/core`)

**Files:**
- Create: `packages/core/src/opencode/types.ts`
- Create: `packages/core/src/opencode/prompts.ts`
- Create: `packages/core/src/opencode/triage-parser.ts`
- Create: `packages/core/src/opencode/event-mapper.ts`
- Create: `packages/core/src/opencode/bridge.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/opencode/__tests__/triage-parser.test.ts`
- Test: `packages/core/src/opencode/__tests__/event-mapper.test.ts`
- Test: `packages/core/src/opencode/__tests__/bridge.test.ts`

**Interfaces:**
- Consumes: `AppConfig`, `resolveAppLanguage` from Task 2; `@opencode/client` and `@opencode/client/service`.
- Produces:
  - `AgentActivity`: `{ phase: "connecting" | "thinking" | "tool" | "skill" | "streaming" | "permission" | "idle" | "error"; detail?: string }`
  - `TriageResult`: `{ summary: string; suggestion: string | null }`
  - `ConnectionState`: `{ status: "connected"; url: string } | { status: "not_installed" | "service_error" | "no_auth"; message: string }`
  - `PendingPermission`: `{ id: string; action: string; resource: string; description?: string }`
  - `buildTriagePrompt(defaultLang: string): string` & `buildDirectPromptInstruction(defaultLang: string): string` (encodes 3-tier override `user > app > system` and direct/concise minimal-reasoning guidance)
  - `parseTriageResponse(rawText: string): TriageResult`
  - `mapOpenCodeEvent(event: OpenCodeEvent, targetSessionId: string): MappedSessionUpdate | null`
  - `OpenCodeBridge`: `ensureConnected(): Promise<ConnectionState>`, `listModels()`, `listAgents()`, `listProviders()`, `startTriageSession(input: { pngBase64: string; config: AppConfig }): Promise<{ sessionId: string }>`, `startDirectSession(input: { text: string; pngBase64?: string; config: AppConfig }): Promise<{ sessionId: string }>`, `sendFollowUp(sessionId: string, text: string): Promise<void>`, `interrupt(sessionId: string): Promise<void>`, `replyPermission(permissionId: string, decision: "allow" | "deny"): Promise<void>`, `getSessionMessages(sessionId: string): Promise<WidgetMessage[]>`, `subscribeSession(sessionId: string, onUpdate: (u: MappedSessionUpdate) => void): () => void`

- [ ] **Step 1: Write failing tests covering triage parsing, SSE event mapping, and bridge lifecycle (including Review Focus #2, #3, #5)**
  - `triage-parser.test.ts`:
    - Parses valid JSON `{"summary":"...","suggestion":"..."}` (both raw and inside ` ```json ``` ` fences).
    - **Review Focus #2:** When LLM ignores JSON and replies with plain multi-line prose, extracts the first 1–2 sentences cleanly and returns `suggestion: null` without throwing or leaking `{`/`}` artifacts.
  - `event-mapper.test.ts`:
    - Ignores events belonging to other `sessionID`s.
    - Maps `session.reasoning.started` → `thinking`, `session.tool.called` → `{ phase: "tool", detail: toolName }`, `session.skill.activated` → `{ phase: "skill", detail: skillName }`, `session.text.delta` → `{ type: "text_delta", delta }`, `permission.asked` → `{ type: "permission", ... }`, `session.idle` / `session.execution.succeeded` → `{ phase: "idle" }`, `session.execution.failed` → `{ phase: "error", detail }`.
  - `bridge.test.ts` (injecting mock `Service` + mock `OpenCodeClient`):
    - Calls `Service.ensure()`, creates session in `config.opencode.workspaceDir`, passes inline PNG data URI (`data:image/png;base64,...`, `source: { type: "inline" }`) on triage.
    - Initial triage passes read-only `permissions: [{ action: "*", resource: "*", effect: "deny" }]` (or read-only policy) so triage never triggers unprompted tool prompts; follow-ups run normally.
    - **Review Focus #3:** Maps `ENOENT` / spawn failure → `not_installed`, connection error → `service_error`, empty credentials/providers → `no_auth`.
    - **Review Focus #5:** `interrupt(sessionId)` invokes `client.session.interrupt({ sessionID })` and unsubscribing stops forwarding late SSE deltas.
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/core/src/opencode`
  Expected: FAIL.
- [ ] **Step 3: Implement `types.ts`, `prompts.ts`, `triage-parser.ts`, `event-mapper.ts`, and `bridge.ts`**
  - `prompts.ts`: Triage prompt asks for strict compact JSON `{"summary":"...","suggestion":"..."}`, max 2 short sentences in `summary`, 1 crisp question in `suggestion`, direct with no filler. Direct/follow-up program instruction enforces `user language > app language > system locale` and concise directness.
  - `bridge.ts`: Accept optional dependency injection `{ service, makeClient }` for deterministic testing; default to `@opencode/client/service` (`Service.ensure`, `Service.headers`) and `OpenCode.make`.
- [ ] **Step 4: Run tests and verify pass**
  Run: `npx vitest run packages/core/src/opencode`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/core/src/opencode packages/core/src/index.ts
  git commit -m "feat(core): add OpenCode v2 client bridge, event mapper, and triage parser"
  ```

---

### Task 4: Voice STT Provider & Auto-Listen Controller (`packages/core`)

**Files:**
- Create: `packages/core/src/voice/types.ts`
- Create: `packages/core/src/voice/openai-provider.ts`
- Create: `packages/core/src/voice/controller.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/voice/__tests__/voice.test.ts`

**Interfaces:**
- Produces:
  - `SttProvider`: `readonly id: string; transcribe(audio: Uint8Array, opts: { mimeType: string; language?: string; signal?: AbortSignal }): Promise<{ text: string }>`
  - `OpenAiCompatibleSttProvider(opts: { baseUrl: string; apiKey?: string; model: string; fetchImpl?: typeof fetch }): SttProvider`
  - `VoiceSelectionDecision`: `resolveSelectionVoiceAction(input: { autoListenAfterSelection: boolean; sttConfigured: boolean }): "auto_listen" | "triage"`
  - `finalizeAutoListen(input: { cancelled: boolean; transcript: string }): { action: "submit_voice"; text: string } | { action: "fallback_triage" }`

- [ ] **Step 1: Write failing tests (including Review Focus #5)**
  - Sends `multipart/form-data` with `file`, `model`, optional `language`, and `Authorization: Bearer ...` (omitting header cleanly when local Whisper server needs no `apiKey`) to `{normalizedBaseUrl}/audio/transcriptions`.
  - Throws typed `SttError("unconfigured" | "network" | "http_error")` on non-2xx or empty base URL.
  - **Review Focus #5:** `resolveSelectionVoiceAction` returns `"triage"` (not `"auto_listen"`) if `sttConfigured` is false; `finalizeAutoListen` returns `"fallback_triage"` when recording is cancelled or transcript is empty/whitespace (pure silence).
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/core/src/voice`
  Expected: FAIL.
- [ ] **Step 3: Implement `types.ts`, `openai-provider.ts`, and `controller.ts`**
- [ ] **Step 4: Run tests and verify pass**
  Run: `npx vitest run packages/core/src/voice`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/core/src/voice packages/core/src/index.ts
  git commit -m "feat(core): add extensible SttProvider and OpenAI-compatible voice adapter"
  ```

---

### Task 5: OpenCode Handoff Detector & Launcher (`packages/core`)

**Files:**
- Create: `packages/core/src/handoff/detector.ts`
- Create: `packages/core/src/handoff/launcher.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/handoff/__tests__/handoff.test.ts`

**Interfaces:**
- Consumes: `AppConfig["opencode"]` from Task 2.
- Produces:
  - `DetectedOpenCodeInstall`: `{ cliPath: string | null; desktopCommand: string | null; terminalCommand: string | null; needsChoice: boolean }`
  - `detectOpenCodeInstall(deps?: ProbeDeps): Promise<DetectedOpenCodeInstall>`
  - `resolveHandoffPlan(input: { sessionId: string; workspaceDir: string; preference: "auto" | "cli" | "desktop"; terminalOverride?: string; detected: DetectedOpenCodeInstall }): { target: "cli" | "desktop"; command: string; args: string[]; cwd: string }`
  - `launchHandoff(plan, spawnImpl?): void` (spawns detached with `stdio: "ignore"` and `unref()`)

- [ ] **Step 1: Write failing tests**
  - Detects CLI only → `needsChoice: false`, resolves CLI in detected terminal (`konsole -e opencode --session <id>` / `kitty opencode --session <id>` / `gnome-terminal -- opencode --session <id>` / etc., respecting `$TERMINAL` and `terminalOverride`).
  - Detects both CLI and Desktop → `needsChoice: true` (used by onboarding to ask user).
  - Preference `"desktop"` falls back cleanly to CLI if Desktop is not installed; throws typed `HandoffError("not_installed")` if neither exists.
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/core/src/handoff`
  Expected: FAIL.
- [ ] **Step 3: Implement `detector.ts` and `launcher.ts`**
  Scan `$PATH` + `~/.opencode/bin/opencode` for CLI; check `opencode-desktop` / `~/.local/share/applications/*opencode*.desktop` / `/usr/share/applications/*opencode*.desktop` for Desktop; support standard Linux terminal emulator arg formats (`konsole`, `kitty`, `alacritty`, `ghostty`, `wezterm`, `foot`, `gnome-terminal`, `xfce4-terminal`, `xterm`).
- [ ] **Step 4: Run tests and verify pass**
  Run: `npx vitest run packages/core/src/handoff`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/core/src/handoff packages/core/src/index.ts
  git commit -m "feat(core): add OpenCode CLI/Desktop handoff detector and launcher"
  ```

---

### Task 6: Linux Environment Detection, Desktop Entry & Autostart (`packages/platform-linux`)

**Files:**
- Create: `packages/platform-linux/src/env/detect.ts`
- Create: `packages/platform-linux/src/desktop-entry/manager.ts`
- Modify: `packages/platform-linux/src/index.ts`
- Test: `packages/platform-linux/src/env/__tests__/detect.test.ts`
- Test: `packages/platform-linux/src/desktop-entry/__tests__/manager.test.ts`

**Interfaces:**
- Produces:
  - `APP_DESKTOP_ID = "dev.dethrandir.TuxSelect"`
  - `LinuxEnvironment`: `{ sessionType: "wayland" | "x11" | "unknown"; desktop: "kde" | "gnome" | "hyprland" | "sway" | "cosmic" | "xfce" | "other"; portals: { globalShortcuts: boolean; screenCast: boolean; screenshot: boolean } }`
  - `detectLinuxEnvironment(env?: NodeJS.ProcessEnv, introspectImpl?: () => Promise<string>): Promise<LinuxEnvironment>`
  - `ensureDesktopEntry(execPath: string, dirs?: XdgDirs): Promise<string>` (writes `~/.local/share/applications/dev.dethrandir.TuxSelect.desktop`)
  - `setAutostart(enabled: boolean, execPath: string, dirs?: XdgDirs): Promise<boolean>` (writes/removes `~/.config/autostart/dev.dethrandir.TuxSelect.desktop`)
  - `isAutostartEnabled(dirs?: XdgDirs): Promise<boolean>`

- [ ] **Step 1: Write failing tests**
  - Detects Wayland KDE, Wayland GNOME, Wayland Hyprland, X11 XFCE from `XDG_SESSION_TYPE`, `WAYLAND_DISPLAY`, `XDG_CURRENT_DESKTOP`.
  - Parses D-Bus introspect XML for `GlobalShortcuts`, `ScreenCast`, `Screenshot` portal availability; degrades cleanly to `false` if `dbus-send`/`gdbus` unavailable.
  - Writes valid freedesktop `.desktop` file with `StartupWMClass=dev.dethrandir.TuxSelect`, `Exec=<execPath> start`, and toggles autostart file cleanly.
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/platform-linux/src/env packages/platform-linux/src/desktop-entry`
  Expected: FAIL.
- [ ] **Step 3: Implement `detect.ts` and `manager.ts`**
- [ ] **Step 4: Run tests and verify pass**
  Run: `npx vitest run packages/platform-linux/src/env packages/platform-linux/src/desktop-entry`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/platform-linux/src/env packages/platform-linux/src/desktop-entry packages/platform-linux/src/index.ts
  git commit -m "feat(platform-linux): add desktop env detection and XDG desktop/autostart manager"
  ```

---

### Task 7: Linux Screen Capture Pipeline & HiDPI Cropper (`packages/platform-linux`)

**Files:**
- Create: `packages/platform-linux/src/capture/types.ts`
- Create: `packages/platform-linux/src/capture/crop.ts`
- Create: `packages/platform-linux/src/capture/provider.ts`
- Modify: `packages/platform-linux/src/index.ts`
- Test: `packages/platform-linux/src/capture/__tests__/capture.test.ts`

**Interfaces:**
- Consumes: `LinuxEnvironment` from Task 6.
- Produces:
  - `LogicalRect`: `{ x: number; y: number; width: number; height: number }`
  - `CaptureFrame`: `{ pngBuffer: Buffer; width: number; height: number; scaleFactor: number; newRestoreToken?: string }`
  - `ImageCropper`: `(pngBuffer: Buffer, physicalRect: LogicalRect) => Buffer` (implemented in `apps/desktop` via built-in `electron.nativeImage.createFromBuffer(buf).crop(rect).toPNG()` — zero native deps!)
  - `scaleAndClampCropRect(logicalRect: LogicalRect, frameWidth: number, frameHeight: number, scaleFactor: number): LogicalRect`
  - `createScreenCaptureProvider(deps: CaptureDeps): ScreenCaptureProvider` with `captureActiveMonitor(opts: { scaleFactor: number; restoreToken?: string }): Promise<CaptureFrame>`

- [ ] **Step 1: Write failing tests (including Review Focus #1 & #4)**
  - **Review Focus #1:** `scaleAndClampCropRect` scales logical coordinates by `scaleFactor: 2` and clamps out-of-bounds right/bottom edges strictly inside `[0, frameWidth] x [0, frameHeight]` with minimum `1x1`.
  - Wayland path tries silent `org.freedesktop.portal.Screenshot` (`interactive: false`) first (no permanent privacy badge, deletes temporary URI file after reading bytes into memory); falls back to on-demand Electron `desktopCapturer` if portal declines/unavailable.
  - **Review Focus #4:** If a saved `restore_token` is rejected by portal, clears the stale token and retries once cleanly without looping; propagates a clear `CaptureError("permission_denied" | "failed")` if user cancels.
  - X11 path grabs active monitor directly via `desktopCapturer` adapter with zero portal call.
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/platform-linux/src/capture`
  Expected: FAIL.
- [ ] **Step 3: Implement `types.ts`, `crop.ts`, and `provider.ts`**
  Implement Wayland portal `org.freedesktop.portal.Screenshot` call cleanly via D-Bus (`gdbus` / lightweight pure-JS D-Bus helper with strict timeout and zero shell injection using `execFile` args array), cleaning up the portal-written temp file immediately after reading into a `Buffer`.
- [ ] **Step 4: Run tests and verify pass**
  Run: `npx vitest run packages/platform-linux/src/capture`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/platform-linux/src/capture packages/platform-linux/src/index.ts
  git commit -m "feat(platform-linux): add Wayland/X11 screen capture pipeline and HiDPI cropper"
  ```

---

### Task 8: Overlay Geometry, Shape Sync Controller & IPC Socket (`packages/platform-linux`)

**Files:**
- Create: `packages/platform-linux/src/overlay-window/geometry.ts`
- Create: `packages/platform-linux/src/overlay-window/shape-sync.ts`
- Create: `packages/platform-linux/src/ipc/socket.ts`
- Modify: `packages/platform-linux/src/index.ts`
- Test: `packages/platform-linux/src/overlay-window/__tests__/geometry-shape.test.ts`
- Test: `packages/platform-linux/src/ipc/__tests__/socket.test.ts`

**Interfaces:**
- Consumes: `LogicalRect` from Task 7.
- Produces:
  - `MIN_SELECTION_PX = 12`
  - `isValidSelection(rect: LogicalRect): boolean`
  - `computeAnchoredWidgetPosition(input: { anchor: LogicalRect | { x: number; y: number }; widgetSize: { width: number; height: number }; workArea: LogicalRect; margin?: number }): { x: number; y: number }`
  - `ShapeSyncController(target: { setShape(rects: LogicalRect[]): void })`: `applyWidgetRect(rect: LogicalRect): void`, `beginDrag(): void`, `endDrag(rect: LogicalRect): void`, `resetFullSurface(): void` (deduplicates identical rounded rects to avoid Wayland Mutter `wl_surface` commit churn!)
  - `getSocketPath(env?: NodeJS.ProcessEnv): string` (`$XDG_RUNTIME_DIR/tux-select.sock`)
  - `createIpcSocketServer(socketPath: string, onCommand: (cmd: "trigger" | "settings" | "ping") => void): Promise<{ close(): Promise<void> }>`
  - `sendIpcCommand(socketPath: string, cmd: "trigger" | "settings" | "ping", timeoutMs?: number): Promise<boolean>`

- [ ] **Step 1: Write failing tests (including Review Focus #1)**
  - **Review Focus #1:** `isValidSelection` rejects drags `<12px` in either axis; `computeAnchoredWidgetPosition` places widget right of selection by default, flips left when overflowing right edge, and clamps cleanly inside `workArea` with padding on all 4 sides.
  - `ShapeSyncController` rounds coordinates to integers, suppresses duplicate `setShape` calls with identical rects, resets to `[]` on `beginDrag()`, and restores `[roundedRect]` on `endDrag()`.
  - `socket.test.ts`: Starts real temp Unix socket server, sends `"trigger"` and `"settings"` commands, cleans stale socket file on startup, returns `false` cleanly when no daemon is listening.
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/platform-linux/src/overlay-window packages/platform-linux/src/ipc`
  Expected: FAIL.
- [ ] **Step 3: Implement `geometry.ts`, `shape-sync.ts`, and `socket.ts`**
- [ ] **Step 4: Run tests and verify pass**
  Run: `npx vitest run packages/platform-linux/src/overlay-window packages/platform-linux/src/ipc`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/platform-linux/src/overlay-window packages/platform-linux/src/ipc packages/platform-linux/src/index.ts
  git commit -m "feat(platform-linux): add widget clamping, setShape controller, and IPC socket"
  ```

---

### Task 9: Translucent Overlay & Floating Stacked-Bubble Widget (`packages/ui`)

**Files:**
- Create: `packages/ui/vite.config.ts`, `packages/ui/index.html`, `packages/ui/src/main.tsx`, `packages/ui/src/bridge.ts`
- Create: `packages/ui/src/styles/tokens.css`
- Create: `packages/ui/src/hooks/useVoiceRecorder.ts`
- Create: `packages/ui/src/components/SelectionOverlay.tsx`
- Create: `packages/ui/src/components/ActivityPill.tsx`
- Create: `packages/ui/src/components/MessageBubble.tsx`
- Create: `packages/ui/src/components/PermissionPill.tsx`
- Create: `packages/ui/src/components/PromptBar.tsx`
- Create: `packages/ui/src/components/FloatingWidget.tsx`
- Test: `packages/ui/src/components/__tests__/ui-logic.test.ts`

**Interfaces:**
- Consumes: `AgentActivity`, `WidgetMessage`, `PendingPermission`, `createTranslator` from `@tux-select/core`; `isValidSelection`, `computeAnchoredWidgetPosition` from `@tux-select/platform-linux`; typed `window.tuxSelect` preload API.
- Produces: Static Vite production build in `packages/ui/dist/` supporting views `?view=overlay`, `?view=settings`, `?view=onboarding`, reporting exact bounding box changes via `ResizeObserver` -> `window.tuxSelect.updateShape(rect)` for Wayland click-through.

- [ ] **Step 1: Write failing unit tests for pure UI state helpers**
  Test key-to-skip filter (printable single characters trigger skip-to-prompt; `Ctrl`/`Alt`/`Meta` combos and `Shift`/`CapsLock` do not; `Escape` dismisses), ghost `Tab` acceptance (only when input is empty and suggestion exists), and Markdown sanitizer (strips `<script>`/`onerror` while preserving code blocks and copy targets).
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/ui`
  Expected: FAIL.
- [ ] **Step 3: Implement `tokens.css`, `useVoiceRecorder.ts`, and overlay + floating bubble components**
  - **Anti-slop craft:** Frosted translucent dark/light theme tokens (`backdrop-filter: blur(22px)`, subtle `1px solid` hairline borders, soft layered shadows), spring cubic-bezier entry/morph animations (`@keyframes bubbleIn`, `cardMorph`), animated bouncing dots inside `ActivityPill` for `thinking`/`tool`/`skill`/`streaming`.
  - **`SelectionOverlay.tsx`:** Displays optional frozen active-monitor backdrop *only* during selection; drag draws sleek rounded marquee; releasing drag `>=12px` immediately hides backdrop and fires `onRegionSelected(rect)`; typing any printable key immediately hides backdrop and opens `FloatingWidget` at pointer/center with that character in the input; `Esc` closes.
  - **`FloatingWidget.tsx`:** Vertically stacked floating bubbles (compact cropped preview chip when image attached, agent summary & streaming Markdown replies with one-click code copy + full copy, user bubbles, inline `PermissionPill` when `permission.asked` arrives), draggable minimal top grip (`beginDrag`/`endDrag` synced with `setShape`), `ResizeObserver` keeping `setShape` pixel-exact whenever bubbles grow/stream.
  - **`PromptBar.tsx`:** Ghost suggestion rendered inline behind transparent input with subtle `Tab` pill; mic toggle button wired to `useVoiceRecorder` (Web Audio `AnalyserNode` RMS silence VAD auto-stop ~1.5s silence after speech onset + manual stop); compact OpenCode handoff icon button next to send.
- [ ] **Step 4: Run tests and verify Vite build succeeds**
  Run: `npx vitest run packages/ui && npm run build --workspace=@tux-select/ui`
  Expected: All unit tests PASS and `packages/ui/dist/index.html` builds cleanly.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/ui
  git commit -m "feat(ui): build minimal selection overlay and floating stacked-bubble widget"
  ```

---

### Task 10: Floating Settings Widget & First-Run Onboarding (`packages/ui`)

**Files:**
- Create: `packages/ui/src/components/SettingsWidget.tsx`
- Create: `packages/ui/src/components/OnboardingCard.tsx`
- Modify: `packages/ui/src/main.tsx` (route `?view=overlay | settings | onboarding`)
- Test: `packages/ui/src/components/__tests__/settings-onboarding.test.ts`

**Interfaces:**
- Consumes: `AppConfig`, `ConnectionState`, `DetectedOpenCodeInstall`, `createTranslator` from `@tux-select/core`; `window.tuxSelect` preload methods (`getConfig`, `updateConfig`, `setSttApiKey`, `getOpenCodeStatus`, `listModels`, `listAgents`, `testSttConnection`, `completeOnboarding`).
- Produces: Floating glassmorphic Settings card (4 crisp compact tabs: OpenCode, Capture & Shortcut, Appearance & Language, Voice) and 3-step First-Run Onboarding card (OpenCode status/auth check, CLI vs Desktop preference when `needsChoice`, one-time Wayland portal/desktop-entry setup).

- [ ] **Step 1: Write failing tests for settings/onboarding state logic**
  - Validates onboarding step skipping (skips CLI/Desktop step when only one is installed; skips Wayland portal step on X11; surfaces actionable hint when OpenCode is `not_installed` or `no_auth` — **Review Focus #3**).
  - Validates config patch generation from Settings form changes (never includes raw `apiKey` in `AppConfig` patch — sends key separately via `setSttApiKey`).
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run packages/ui/src/components/__tests__/settings-onboarding.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `SettingsWidget.tsx`, `OnboardingCard.tsx`, and view routing in `main.tsx`**
  Keep copy ultra-minimal, zero explanatory paragraphs, live OpenCode model/agent dropdowns, instant theme & language preview, `Esc`/`×` closes cleanly.
- [ ] **Step 4: Run tests and rebuild UI**
  Run: `npx vitest run packages/ui && npm run build --workspace=@tux-select/ui`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/ui/src/components packages/ui/src/main.tsx
  git commit -m "feat(ui): add floating visual settings widget and first-run onboarding"
  ```

---

### Task 11: Electron Main Daemon, System Tray, CLI (`tux-select`) & Distribution (`apps/desktop` + root)

**Files:**
- Create: `apps/desktop/src/ipc-contracts.ts`
- Create: `apps/desktop/src/secret-store.ts`
- Create: `apps/desktop/src/preload.ts`
- Create: `apps/desktop/src/tray.ts`
- Create: `apps/desktop/src/shortcuts.ts`
- Create: `apps/desktop/src/overlay-controller.ts`
- Create: `apps/desktop/src/doctor.ts`
- Create: `apps/desktop/src/main.ts`
- Create: `apps/desktop/bin/tux-select.mjs`
- Modify: `README.md`, `README_TR.md`
- Test: `apps/desktop/src/__tests__/overlay-controller.test.ts`
- Test: `apps/desktop/src/__tests__/doctor.test.ts`

**Interfaces:**
- Consumes: All exports from `@tux-select/core` and `@tux-select/platform-linux`; built UI from `packages/ui/dist/`.
- Produces: Global `tux-select` CLI (`start`, `trigger`, `settings`, `autostart enable|disable`, `doctor`), running Electron tray daemon, and end-to-end working app.

- [ ] **Step 1: Write failing tests for `OverlayController` and `doctor` (including Review Focus #3, #4, #5)**
  - `overlay-controller.test.ts`:
    - Re-triggering while open aborts active session via `bridge.interrupt(sessionId)` before starting fresh selection (**Review Focus #5**).
    - Dismissing (`Esc`/`×`) interrupts active turn, destroys/hides renderer window (zero idle windows), and remembers `lastSessionId` for Tray *"Reopen Last Session"* and *"Open Last Session in OpenCode"*.
    - Region selection with `autoListenAfterSelection: true` + configured STT defers triage and enters listening mode; silent/cancelled voice falls back to triage (**Review Focus #5**).
    - Handoff invokes `launchHandoff` with active `sessionId` and immediately dismisses the widget.
  - `doctor.test.ts`:
    - Formats clear status report for session type, compositor, portals, `.desktop` file, OpenCode service status (`not_installed` / `no_auth` / `connected`), and CLI/Desktop detection (**Review Focus #3**).
- [ ] **Step 2: Run tests to verify failure**
  Run: `npx vitest run apps/desktop`
  Expected: FAIL.
- [ ] **Step 3: Implement Electron main modules (`ipc-contracts.ts`, `secret-store.ts`, `preload.ts`, `tray.ts`, `shortcuts.ts`, `overlay-controller.ts`, `doctor.ts`, `main.ts`) and `bin/tux-select.mjs`**
  - `main.ts`:
    - Set `app.setDesktopName("dev.dethrandir.TuxSelect.desktop")`, `--ozone-platform-hint=auto`, `--enable-features=GlobalShortcutsPortal`.
    - Enforce `app.requestSingleInstanceLock()`, install `.desktop` entry on first run, start Unix socket IPC server, bind global shortcut (logging clean fallback hint if portal unavailable — **Review Focus #4**), create localized System Tray (*Select / Ask*, *Reopen Last Session*, *Open Last Session in OpenCode*, *Settings*, *Quit*).
    - Wayland overlay window: `workArea`-sized frameless transparent `alwaysOnTop: true` (`'screen-saver'`), `skipTaskbar: true`, `hasShadow: false`, driven by `ShapeSyncController`. X11 overlay window: selection fullscreen transparent -> morphs cleanly to real small frameless transparent `alwaysOnTop` window at `(x, y)`.
    - Clean SVG/PNG tray & app icons bundled in `apps/desktop/assets/`.
  - `bin/tux-select.mjs`:
    - `tux-select` / `tux-select start`: spawns Electron daemon detached (or no-ops if socket responds to `ping`).
    - `tux-select trigger`: sends `"trigger"` to socket; if daemon not running, launches daemon with `--trigger-on-ready`.
    - `tux-select settings`: sends `"settings"` to socket (or launches daemon with `--open-settings`).
    - `tux-select autostart enable|disable`: delegates to `setAutostart()`.
    - `tux-select doctor`: runs `runDoctor()` and prints formatted output (no Electron launch needed).
- [ ] **Step 4: Update `README.md` and `README_TR.md`**
  Document `npm install -g tux-select`, OpenCode prerequisite, single-shortcut workflow (drag to select, type to skip, voice, OpenCode handoff), Sway/i3 `tux-select trigger` fallback, and CLI subcommands.
- [ ] **Step 5: Run full test suite, typecheck, build, and live CLI `doctor` smoke test**
  Run: `npm run typecheck && npm test && npm run build && node apps/desktop/bin/tux-select.mjs doctor`
  Expected: Zero TS errors, all Vitest suites PASS, all workspace builds succeed, `doctor` prints accurate diagnostics for KDE Wayland + OpenCode v2.5.1.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/desktop README.md README_TR.md
  git commit -m "feat(desktop): add Electron tray daemon, global CLI, and v2 docs"
  ```

---

## Verification Checklist Before Release

- [ ] `npm run typecheck && npm test && npm run build` passes with zero errors.
- [ ] `npm pack --dry-run` verifies global package includes `apps/desktop/bin/tux-select.mjs`, compiled `dist/` outputs, and `packages/ui/dist/` without stray source artifacts or `.venv`.
- [ ] Live smoke test on KDE Plasma 6 Wayland: `tux-select doctor`, `tux-select start`, tray menu items (localized EN & TR), shortcut drag-select → frozen selection → instant unfreeze + floating stacked bubbles + click-through outside card + ghost `Tab` suggestion + live agent activity pill + OpenCode CLI handoff + type-to-skip + `Esc` cancel.
