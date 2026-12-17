import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildDbusMethodCall,
  callScreenshotPortalViaDbus,
  parseDbusMessage,
  parseDbusSessionAddress,
} from "../dbus-portal.js";

/** Helper to encode a D-Bus wire string (uint32 len + utf8 + NUL) with 4-byte alignment. */
function align4(bufs: Buffer[], offset: number): number {
  const pad = (4 - (offset % 4)) % 4;
  if (pad > 0) {
    bufs.push(Buffer.alloc(pad));
  }
  return offset + pad;
}

function align8(bufs: Buffer[], offset: number): number {
  const pad = (8 - (offset % 8)) % 8;
  if (pad > 0) {
    bufs.push(Buffer.alloc(pad));
  }
  return offset + pad;
}

function encodeString(bufs: Buffer[], offset: number, value: string): number {
  let pos = align4(bufs, offset);
  const strBuf = Buffer.from(value, "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(strBuf.length, 0);
  bufs.push(lenBuf, strBuf, Buffer.from([0]));
  pos += 4 + strBuf.length + 1;
  return pos;
}

function encodeSignature(bufs: Buffer[], offset: number, sig: string): number {
  const sigBuf = Buffer.from(sig, "utf8");
  bufs.push(Buffer.from([sigBuf.length]), sigBuf, Buffer.from([0]));
  return offset + 1 + sigBuf.length + 1;
}

function buildDbusHeaderAndBody(opts: {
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
  const fields: Buffer[] = [];
  let pos = 0;

  const pushHeaderField = (
    code: number,
    variantSig: string,
    writeVal: (bufs: Buffer[], p: number) => number,
  ) => {
    pos = align8(fields, pos);
    fields.push(Buffer.from([code]));
    pos += 1;
    pos = encodeSignature(fields, pos, variantSig);
    pos = writeVal(fields, pos);
  };

  if (opts.path) {
    pushHeaderField(1, "o", (b, p) => encodeString(b, p, opts.path!));
  }
  if (opts.interfaceName) {
    pushHeaderField(2, "s", (b, p) => encodeString(b, p, opts.interfaceName!));
  }
  if (opts.member) {
    pushHeaderField(3, "s", (b, p) => encodeString(b, p, opts.member!));
  }
  if (opts.errorName) {
    pushHeaderField(4, "s", (b, p) => encodeString(b, p, opts.errorName!));
  }
  if (opts.replySerial !== undefined) {
    pushHeaderField(5, "u", (b, p) => {
      const np = align4(b, p);
      const u = Buffer.alloc(4);
      u.writeUInt32LE(opts.replySerial!, 0);
      b.push(u);
      return np + 4;
    });
  }
  if (opts.signature) {
    pushHeaderField(8, "g", (b, p) => encodeSignature(b, p, opts.signature!));
  }

  const fieldsBuf = Buffer.concat(fields);
  const fixed = Buffer.alloc(16);
  fixed[0] = "l".charCodeAt(0);
  fixed[1] = opts.type;
  fixed[2] = 0;
  fixed[3] = 1;
  fixed.writeUInt32LE(opts.body.length, 4);
  fixed.writeUInt32LE(opts.serial, 8);
  fixed.writeUInt32LE(fieldsBuf.length, 12);

  const headerUnpadded = Buffer.concat([fixed, fieldsBuf]);
  const padLen = (8 - (headerUnpadded.length % 8)) % 8;
  return Buffer.concat([headerUnpadded, Buffer.alloc(padLen), opts.body]);
}

function encodeSingleStringBody(value: string): Buffer {
  const bufs: Buffer[] = [];
  encodeString(bufs, 0, value);
  return Buffer.concat(bufs);
}

function encodePortalResponseBody(responseCode: number, uri?: string): Buffer {
  const bufs: Buffer[] = [];
  const u = Buffer.alloc(4);
  u.writeUInt32LE(responseCode, 0);
  bufs.push(u);
  let pos = 4;

  // a{sv} array length placeholder
  const dictEntries: Buffer[] = [];
  let dpos = 0;
  if (uri !== undefined) {
    dpos = align8(dictEntries, dpos);
    dpos = encodeString(dictEntries, dpos, "uri");
    dpos = encodeSignature(dictEntries, dpos, "s");
    dpos = encodeString(dictEntries, dpos, uri);
  }
  const dictBuf = Buffer.concat(dictEntries);
  const arrLen = Buffer.alloc(4);
  arrLen.writeUInt32LE(dictBuf.length, 0);
  bufs.push(arrLen);
  pos += 4;
  // align to 8 for struct element inside a{sv}
  pos = align8(bufs, pos);
  bufs.push(dictBuf);
  return Buffer.concat(bufs);
}

describe("pure-TS D-Bus Screenshot portal client", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "tux-select-dbus-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("parses unix:path session bus addresses", () => {
    expect(parseDbusSessionAddress("unix:path=/run/user/1000/bus")).toBe(
      "/run/user/1000/bus",
    );
    expect(
      parseDbusSessionAddress("unix:path=/tmp/my%20bus/sock,guid=abc123"),
    ).toBe("/tmp/my bus/sock");
    expect(parseDbusSessionAddress("")).toBeNull();
  });

  it("round-trips a built D-Bus method call header cleanly", () => {
    const raw = buildDbusMethodCall({
      serial: 7,
      destination: "org.freedesktop.DBus",
      path: "/org/freedesktop/DBus",
      interfaceName: "org.freedesktop.DBus",
      member: "Hello",
    });
    const parsed = parseDbusMessage(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.message.type).toBe(1);
    expect(parsed!.message.serial).toBe(7);
    expect(parsed!.message.member).toBe("Hello");
    expect(parsed!.message.path).toBe("/org/freedesktop/DBus");
    expect(parsed!.bytesConsumed).toBe(raw.length);
  });

  it("completes SASL auth, Hello, AddMatch, Screenshot, and receives unicast Request::Response on one socket", async () => {
    const socketPath = join(tempDir, "session.sock");
    const receivedMembers: string[] = [];

    const server = net.createServer((conn) => {
      let authDone = false;
      let buf = Buffer.alloc(0);
      let nextSerial = 100;
      let expectedReqPath = "";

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
          if (!parsed) {
            break;
          }
          buf = buf.subarray(parsed.bytesConsumed);
          const msg = parsed.message;
          if (msg.member) {
            receivedMembers.push(msg.member);
          }

          if (msg.member === "Hello") {
            conn.write(
              buildDbusHeaderAndBody({
                type: 2,
                serial: nextSerial++,
                replySerial: msg.serial,
                signature: "s",
                body: encodeSingleStringBody(":1.4242"),
              }),
            );
          } else if (msg.member === "AddMatch") {
            conn.write(
              buildDbusHeaderAndBody({
                type: 2,
                serial: nextSerial++,
                replySerial: msg.serial,
                body: Buffer.alloc(0),
              }),
            );
          } else if (msg.member === "Screenshot") {
            // Extract handle_token from the request body text
            const bodyStr = msg.body.toString("utf8");
            const tokenMatch = /tuxselect_[a-zA-Z0-9_]+/.exec(bodyStr);
            const token = tokenMatch ? tokenMatch[0] : "tok";
            expectedReqPath = `/org/freedesktop/portal/desktop/request/1_4242/${token}`;

            conn.write(
              buildDbusHeaderAndBody({
                type: 2,
                serial: nextSerial++,
                replySerial: msg.serial,
                signature: "o",
                body: encodeSingleStringBody(expectedReqPath),
              }),
            );

            // Emit unicast Request::Response signal over the SAME connection
            setTimeout(() => {
              conn.write(
                buildDbusHeaderAndBody({
                  type: 4,
                  serial: nextSerial++,
                  path: expectedReqPath,
                  interfaceName: "org.freedesktop.portal.Request",
                  member: "Response",
                  signature: "ua{sv}",
                  body: encodePortalResponseBody(
                    0,
                    "file:///tmp/tux_portal_shot.png",
                  ),
                }),
              );
            }, 10);
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const result = await callScreenshotPortalViaDbus({
        env: { DBUS_SESSION_BUS_ADDRESS: `unix:path=${socketPath}` },
        timeoutMs: 3000,
      });

      expect(receivedMembers).toEqual(["Hello", "AddMatch", "Screenshot"]);
      expect(result).toEqual({
        responseCode: 0,
        uri: "file:///tmp/tux_portal_shot.png",
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
