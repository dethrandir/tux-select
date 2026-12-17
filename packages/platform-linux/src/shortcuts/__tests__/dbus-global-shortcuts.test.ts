import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DbusWriter,
  parseDbusMessage,
} from "../../dbus/session-client.js";
import {
  acceleratorToXdgTrigger,
  createDbusGlobalShortcutsSession,
} from "../dbus-global-shortcuts.js";

function buildDbusWire(opts: {
  type: number; // 2=METHOD_RETURN, 3=ERROR, 4=SIGNAL
  serial: number;
  replySerial?: number;
  path?: string;
  interfaceName?: string;
  member?: string;
  errorName?: string;
  signature?: string;
  body: Buffer;
}): Buffer {
  const fields = new DbusWriter();
  const pushField = (
    code: number,
    variantSig: string,
    writeVal: (w: DbusWriter) => void,
  ) => {
    fields.align(8);
    fields.writeByte(code);
    fields.writeSignature(variantSig);
    writeVal(fields);
  };

  if (opts.path) pushField(1, "o", (w) => w.writeString(opts.path!));
  if (opts.interfaceName) {
    pushField(2, "s", (w) => w.writeString(opts.interfaceName!));
  }
  if (opts.member) pushField(3, "s", (w) => w.writeString(opts.member!));
  if (opts.errorName) pushField(4, "s", (w) => w.writeString(opts.errorName!));
  if (opts.replySerial !== undefined) {
    pushField(5, "u", (w) => w.writeUInt32(opts.replySerial!));
  }
  if (opts.signature) {
    pushField(8, "g", (w) => w.writeSignature(opts.signature!));
  }

  const fieldsBuf = fields.toBuffer();
  const header = new DbusWriter();
  header.writeByte("l".charCodeAt(0));
  header.writeByte(opts.type);
  header.writeByte(0);
  header.writeByte(1);
  header.writeUInt32(opts.body.length);
  header.writeUInt32(opts.serial);
  header.writeUInt32(fieldsBuf.length);
  header.writeBytes(fieldsBuf);
  header.align(8);
  header.writeBytes(opts.body);
  return header.toBuffer();
}

function encodeSingleString(value: string): Buffer {
  const w = new DbusWriter();
  w.writeString(value);
  return w.toBuffer();
}

function encodePortalResponseWithSessionHandle(
  responseCode: number,
  sessionHandle: string,
): Buffer {
  const w = new DbusWriter();
  w.writeUInt32(responseCode);
  w.writeStringVariantDict({ session_handle: sessionHandle });
  return w.toBuffer();
}

function encodePortalResponseWithShortcuts(
  responseCode: number,
  shortcuts: Array<{ id: string; triggerDescription: string }>,
): Buffer {
  const w = new DbusWriter();
  w.writeUInt32(responseCode);

  const dict = new DbusWriter();
  dict.align(8);
  dict.writeString("shortcuts");
  dict.writeSignature("a(sa{sv})");

  const arr = new DbusWriter();
  for (const s of shortcuts) {
    arr.align(8);
    arr.writeString(s.id);
    arr.writeStringVariantDict({ trigger_description: s.triggerDescription });
  }
  const arrBuf = arr.toBuffer();
  dict.writeUInt32(arrBuf.length);
  dict.align(8);
  dict.writeBytes(arrBuf);

  const dictBuf = dict.toBuffer();
  w.writeUInt32(dictBuf.length);
  w.align(8);
  w.writeBytes(dictBuf);
  return w.toBuffer();
}

function encodeActivatedSignal(
  sessionHandle: string,
  shortcutId: string,
): Buffer {
  const w = new DbusWriter();
  w.writeString(sessionHandle);
  w.writeString(shortcutId);
  // timestamp (t = uint64)
  w.align(8);
  const ts = Buffer.alloc(8);
  ts.writeBigUInt64LE(123456n, 0);
  w.writeBytes(ts);
  // options (a{sv})
  w.writeStringVariantDict({});
  return w.toBuffer();
}

describe("acceleratorToXdgTrigger", () => {
  it("converts Electron-style accelerators into XDG shortcut triggers", () => {
    expect(acceleratorToXdgTrigger("Super+X")).toBe("LOGO+x");
    expect(acceleratorToXdgTrigger("Alt+Shift+Space")).toBe("ALT+SHIFT+space");
    expect(acceleratorToXdgTrigger("CommandOrControl+Alt+S")).toBe(
      "CTRL+ALT+s",
    );
    expect(acceleratorToXdgTrigger("Meta+F12")).toBe("LOGO+F12");
    expect(acceleratorToXdgTrigger("Ctrl+Enter")).toBe("CTRL+Return");
    expect(acceleratorToXdgTrigger("   ")).toBe("");
  });
});

describe("createDbusGlobalShortcutsSession", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "tux-select-gs-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("creates session, binds shortcut, fires onActivated on Activated signal, and closes cleanly", async () => {
    const socketPath = join(tempDir, "session.sock");
    const receivedMembers: string[] = [];
    const sessionPath = "/org/freedesktop/portal/desktop/session/1_99/tux_select";
    let activeConn: net.Socket | null = null;
    let nextSerial = 200;

    const server = net.createServer((conn) => {
      activeConn = conn;
      let authDone = false;
      let buf = Buffer.alloc(0);

      conn.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (!authDone) {
          const text = buf.toString("utf8");
          if (text.includes("AUTH EXTERNAL") && text.includes("\r\n")) {
            buf = Buffer.alloc(0);
            conn.write("OK deadbeef0123456789abcdef\r\n");
            return;
          }
          if (text.includes("BEGIN\r\n")) {
            const idx = buf.indexOf(Buffer.from("BEGIN\r\n")) + 7;
            buf = buf.subarray(idx);
            authDone = true;
          } else {
            return;
          }
        }

        while (buf.length > 0) {
          const parsed = parseDbusMessage(buf);
          if (!parsed) break;
          buf = buf.subarray(parsed.bytesConsumed);
          const msg = parsed.message;
          if (msg.member) receivedMembers.push(msg.member);

          if (msg.member === "Hello") {
            conn.write(
              buildDbusWire({
                type: 2,
                serial: nextSerial++,
                replySerial: msg.serial,
                signature: "s",
                body: encodeSingleString(":1.99"),
              }),
            );
          } else if (msg.member === "AddMatch" || msg.member === "Close") {
            conn.write(
              buildDbusWire({
                type: 2,
                serial: nextSerial++,
                replySerial: msg.serial,
                body: Buffer.alloc(0),
              }),
            );
          } else if (msg.member === "CreateSession") {
            const m = /tuxgs_create_[a-zA-Z0-9]+/.exec(
              msg.body.toString("utf8"),
            );
            const reqPath = `/org/freedesktop/portal/desktop/request/1_99/${m?.[0] ?? "c"}`;
            conn.write(
              buildDbusWire({
                type: 2,
                serial: nextSerial++,
                replySerial: msg.serial,
                signature: "o",
                body: encodeSingleString(reqPath),
              }),
            );
            setTimeout(() => {
              conn.write(
                buildDbusWire({
                  type: 4,
                  serial: nextSerial++,
                  path: reqPath,
                  interfaceName: "org.freedesktop.portal.Request",
                  member: "Response",
                  signature: "ua{sv}",
                  body: encodePortalResponseWithSessionHandle(0, sessionPath),
                }),
              );
            }, 5);
          } else if (msg.member === "ListShortcuts") {
            const m = /tuxgs_list_[a-zA-Z0-9]+/.exec(
              msg.body.toString("utf8"),
            );
            const reqPath = `/org/freedesktop/portal/desktop/request/1_99/${m?.[0] ?? "l"}`;
            conn.write(
              buildDbusWire({
                type: 2,
                serial: nextSerial++,
                replySerial: msg.serial,
                signature: "o",
                body: encodeSingleString(reqPath),
              }),
            );
            setTimeout(() => {
              conn.write(
                buildDbusWire({
                  type: 4,
                  serial: nextSerial++,
                  path: reqPath,
                  interfaceName: "org.freedesktop.portal.Request",
                  member: "Response",
                  signature: "ua{sv}",
                  body: encodePortalResponseWithShortcuts(0, []),
                }),
              );
            }, 5);
          } else if (msg.member === "BindShortcuts") {
            expect(msg.body.toString("utf8")).toContain("LOGO+x");
            const m = /tuxgs_bind_[a-zA-Z0-9]+/.exec(
              msg.body.toString("utf8"),
            );
            const reqPath = `/org/freedesktop/portal/desktop/request/1_99/${m?.[0] ?? "b"}`;
            conn.write(
              buildDbusWire({
                type: 2,
                serial: nextSerial++,
                replySerial: msg.serial,
                signature: "o",
                body: encodeSingleString(reqPath),
              }),
            );
            setTimeout(() => {
              conn.write(
                buildDbusWire({
                  type: 4,
                  serial: nextSerial++,
                  path: reqPath,
                  interfaceName: "org.freedesktop.portal.Request",
                  member: "Response",
                  signature: "ua{sv}",
                  body: encodePortalResponseWithShortcuts(0, [
                    { id: "tux-select-trigger", triggerDescription: "Meta+X" },
                  ]),
                }),
              );
            }, 5);
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const onActivated = vi.fn();
      const handle = await createDbusGlobalShortcutsSession({
        accelerator: "Super+X",
        onActivated,
        env: { DBUS_SESSION_BUS_ADDRESS: `unix:path=${socketPath}` },
        timeoutMs: 3000,
      });

      expect(handle.sessionHandle).toBe(sessionPath);
      expect(handle.triggerDescription).toBe("Meta+X");
      expect(receivedMembers).toEqual([
        "Hello",
        "AddMatch",
        "AddMatch",
        "CreateSession",
        "ListShortcuts",
        "BindShortcuts",
      ]);

      // Emit Activated signal over the persistent socket
      activeConn!.write(
        buildDbusWire({
          type: 4,
          serial: nextSerial++,
          path: "/org/freedesktop/portal/desktop",
          interfaceName: "org.freedesktop.portal.GlobalShortcuts",
          member: "Activated",
          signature: "osta{sv}",
          body: encodeActivatedSignal(sessionPath, "tux-select-trigger"),
        }),
      );

      await new Promise((r) => setTimeout(r, 30));
      expect(onActivated).toHaveBeenCalledTimes(1);

      await handle.close();
      expect(receivedMembers).toContain("Close");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
