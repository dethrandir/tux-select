import {
  DbusReader,
  DbusSessionClient,
  DbusWriter,
  PORTAL_BUS_NAME,
  PORTAL_REQUEST_IFACE,
  PORTAL_SESSION_IFACE,
  randomHandleToken,
} from "../dbus/session-client.js";

const PORTAL_GLOBAL_SHORTCUTS_IFACE = "org.freedesktop.portal.GlobalShortcuts";
const DEFAULT_SHORTCUT_ID = "tux-select-trigger";
const DEFAULT_SESSION_TOKEN = "tux_select";
const DEFAULT_DESCRIPTION = "Tux Select — Capture and Ask";

export interface DbusGlobalShortcutsOptions {
  accelerator: string;
  onActivated: () => void;
  shortcutId?: string;
  description?: string;
  sessionHandleToken?: string;
  /** Skip BindShortcuts if ListShortcuts already reports a bound trigger for this shortcutId. */
  skipBindIfAlreadyBound?: boolean;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  onError?: (err: Error) => void;
}

export interface DbusGlobalShortcutsHandle {
  sessionHandle: string;
  shortcutId: string;
  triggerDescription: string;
  close(): Promise<void>;
}

const KEY_NAME_MAP: Record<string, string> = {
  space: "space",
  return: "Return",
  enter: "Return",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  backspace: "BackSpace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "Page_Up",
  pagedown: "Page_Down",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  plus: "plus",
  minus: "minus",
  equal: "equal",
  slash: "slash",
  backslash: "backslash",
  comma: "comma",
  period: "period",
  semicolon: "semicolon",
  quote: "apostrophe",
  backquote: "grave",
  printscreen: "Print",
};

/**
 * Converts an Electron-style accelerator (e.g. `Super+X`, `Alt+Shift+Space`,
 * `CommandOrControl+Alt+S`) into the XDG Shortcuts Specification format
 * (`LOGO+x`, `ALT+SHIFT+space`, `CTRL+ALT+s`).
 */
export function acceleratorToXdgTrigger(accelerator: string): string {
  const tokens = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    return "";
  }

  const modifiers: string[] = [];
  let keyToken = "";

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (
      lower === "super" ||
      lower === "meta" ||
      lower === "cmd" ||
      lower === "command"
    ) {
      if (!modifiers.includes("LOGO")) modifiers.push("LOGO");
    } else if (
      lower === "ctrl" ||
      lower === "control" ||
      lower === "commandorcontrol" ||
      lower === "cmdorctrl"
    ) {
      if (!modifiers.includes("CTRL")) modifiers.push("CTRL");
    } else if (lower === "alt" || lower === "option") {
      if (!modifiers.includes("ALT")) modifiers.push("ALT");
    } else if (lower === "shift") {
      if (!modifiers.includes("SHIFT")) modifiers.push("SHIFT");
    } else {
      keyToken = token;
    }
  }

  if (!keyToken) {
    return "";
  }

  const lowerKey = keyToken.toLowerCase();
  let xkbKey: string;
  if (KEY_NAME_MAP[lowerKey]) {
    xkbKey = KEY_NAME_MAP[lowerKey]!;
  } else if (/^f\d{1,2}$/i.test(keyToken)) {
    xkbKey = keyToken.toUpperCase();
  } else if (keyToken.length === 1) {
    xkbKey = keyToken.toLowerCase();
  } else {
    xkbKey = keyToken;
  }

  return [...modifiers, xkbKey].join("+");
}

function encodeCreateSessionArgs(
  handleToken: string,
  sessionHandleToken: string,
): Buffer {
  const w = new DbusWriter();
  w.writeStringVariantDict({
    handle_token: handleToken,
    session_handle_token: sessionHandleToken,
  });
  return w.toBuffer();
}

function encodeListShortcutsArgs(
  sessionHandle: string,
  handleToken: string,
): Buffer {
  const w = new DbusWriter();
  w.writeString(sessionHandle);
  w.writeStringVariantDict({
    handle_token: handleToken,
  });
  return w.toBuffer();
}

function encodeBindShortcutsArgs(opts: {
  sessionHandle: string;
  shortcutId: string;
  description: string;
  preferredTrigger: string;
  parentWindow: string;
  handleToken: string;
}): Buffer {
  const w = new DbusWriter();
  // o (session_handle)
  w.writeString(opts.sessionHandle);

  // a(sa{sv}) (shortcuts)
  const arrWriter = new DbusWriter();
  arrWriter.align(8);
  arrWriter.writeString(opts.shortcutId);
  const shortcutProps: Record<string, string> = {
    description: opts.description,
  };
  if (opts.preferredTrigger) {
    shortcutProps.preferred_trigger = opts.preferredTrigger;
  }
  arrWriter.writeStringVariantDict(shortcutProps);
  const arrBuf = arrWriter.toBuffer();
  w.writeUInt32(arrBuf.length);
  w.align(8);
  w.writeBytes(arrBuf);

  // s (parent_window)
  w.writeString(opts.parentWindow);

  // a{sv} (options)
  w.writeStringVariantDict({
    handle_token: opts.handleToken,
  });

  return w.toBuffer();
}

function extractShortcutTrigger(
  results: Record<string, unknown>,
  shortcutId: string,
): string | null {
  const shortcuts = results.shortcuts;
  if (!Array.isArray(shortcuts)) {
    return null;
  }
  for (const entry of shortcuts) {
    if (!Array.isArray(entry) || entry.length < 2) {
      continue;
    }
    const id = entry[0];
    const props = entry[1];
    if (id === shortcutId && props && typeof props === "object") {
      const trigger = (props as Record<string, unknown>).trigger_description;
      if (typeof trigger === "string" && trigger.length > 0) {
        return trigger;
      }
    }
  }
  return null;
}

/**
 * Registers a persistent `org.freedesktop.portal.GlobalShortcuts` session over
 * D-Bus and listens for `Activated` signals directly on the session bus socket.
 *
 * Works across KDE Plasma 6 (kglobalaccel), GNOME 48+, and Hyprland without
 * depending on Chromium's `GlobalShortcutsPortal` implementation (which leaves
 * KDE components inactive on Electron 45).
 */
export async function createDbusGlobalShortcutsSession(
  options: DbusGlobalShortcutsOptions,
): Promise<DbusGlobalShortcutsHandle> {
  const shortcutId = options.shortcutId ?? DEFAULT_SHORTCUT_ID;
  const description = options.description ?? DEFAULT_DESCRIPTION;
  const sessionHandleToken =
    options.sessionHandleToken ?? DEFAULT_SESSION_TOKEN;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const preferredTrigger = acceleratorToXdgTrigger(options.accelerator);

  if (!preferredTrigger) {
    throw new Error(
      `Invalid shortcut accelerator: "${options.accelerator}"`,
    );
  }

  const client = await DbusSessionClient.connect({
    env: options.env,
    timeoutMs,
  });

  try {
    await client.addMatch(
      `type='signal',interface='${PORTAL_REQUEST_IFACE}',member='Response'`,
      timeoutMs,
    );
    await client.addMatch(
      `type='signal',interface='${PORTAL_GLOBAL_SHORTCUTS_IFACE}',member='Activated'`,
      timeoutMs,
    );

    // 1. CreateSession
    const createToken = randomHandleToken("tuxgs_create");
    const createResp = await client.callPortalRequest({
      interfaceName: PORTAL_GLOBAL_SHORTCUTS_IFACE,
      member: "CreateSession",
      signature: "a{sv}",
      body: encodeCreateSessionArgs(createToken, sessionHandleToken),
      handleToken: createToken,
      timeoutMs,
    });

    if (createResp.responseCode !== 0) {
      throw new Error(
        `GlobalShortcuts CreateSession rejected (code ${createResp.responseCode})`,
      );
    }

    const sessionHandle =
      typeof createResp.results.session_handle === "string"
        ? createResp.results.session_handle
        : "";
    if (!sessionHandle) {
      throw new Error(
        "GlobalShortcuts CreateSession did not return a session_handle",
      );
    }

    // 2. ListShortcuts to see existing bindings
    let existingTrigger: string | null = null;
    try {
      const listToken = randomHandleToken("tuxgs_list");
      const listResp = await client.callPortalRequest({
        interfaceName: PORTAL_GLOBAL_SHORTCUTS_IFACE,
        member: "ListShortcuts",
        signature: "oa{sv}",
        body: encodeListShortcutsArgs(sessionHandle, listToken),
        handleToken: listToken,
        timeoutMs,
      });
      if (listResp.responseCode === 0) {
        existingTrigger = extractShortcutTrigger(listResp.results, shortcutId);
      }
    } catch {
      // ListShortcuts is optional on some older portal backends; proceed to BindShortcuts.
    }

    // 3. BindShortcuts (unless caller opted to reuse an existing binding)
    let triggerDescription = existingTrigger ?? preferredTrigger;
    if (!(options.skipBindIfAlreadyBound && existingTrigger)) {
      const bindToken = randomHandleToken("tuxgs_bind");
      const bindResp = await client.callPortalRequest({
        interfaceName: PORTAL_GLOBAL_SHORTCUTS_IFACE,
        member: "BindShortcuts",
        signature: "oa(sa{sv})sa{sv}",
        body: encodeBindShortcutsArgs({
          sessionHandle,
          shortcutId,
          description,
          preferredTrigger,
          parentWindow: "",
          handleToken: bindToken,
        }),
        handleToken: bindToken,
        timeoutMs: Math.max(timeoutMs, 30_000),
      });

      if (bindResp.responseCode !== 0) {
        throw new Error(
          `GlobalShortcuts BindShortcuts rejected (code ${bindResp.responseCode})`,
        );
      }

      const boundTrigger = extractShortcutTrigger(bindResp.results, shortcutId);
      if (boundTrigger) {
        triggerDescription = boundTrigger;
      }
    }

    // 4. Listen for Activated(session_handle: o, shortcut_id: s, timestamp: t, options: a{sv})
    const unsubSignal = client.onSignal((msg) => {
      if (
        msg.type !== 4 ||
        msg.interfaceName !== PORTAL_GLOBAL_SHORTCUTS_IFACE ||
        msg.member !== "Activated"
      ) {
        return;
      }
      try {
        const reader = new DbusReader(msg.body, msg.littleEndian);
        const sigSession = reader.readString();
        const sigShortcutId = reader.readString();
        if (sigSession === sessionHandle && sigShortcutId === shortcutId) {
          options.onActivated();
        }
      } catch {
        // Ignore malformed Activated signals
      }
    });

    const unsubClose = client.onClose((err) => {
      if (err) {
        options.onError?.(err);
      }
    });

    let closed = false;
    return {
      sessionHandle,
      shortcutId,
      triggerDescription,
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        unsubSignal();
        unsubClose();
        try {
          await client.call(
            {
              destination: PORTAL_BUS_NAME,
              path: sessionHandle,
              interfaceName: PORTAL_SESSION_IFACE,
              member: "Close",
            },
            1_500,
          );
        } catch {
          // Best-effort session close
        }
        client.close();
      },
    };
  } catch (err) {
    client.close();
    throw err;
  }
}
