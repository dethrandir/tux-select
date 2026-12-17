import { randomBytes } from "node:crypto";
import net from "node:net";
import { CaptureError } from "./types.js";

const PORTAL_BUS_NAME = "org.freedesktop.portal.Desktop";
const PORTAL_OBJECT_PATH = "/org/freedesktop/portal/desktop";
const PORTAL_SCREENSHOT_IFACE = "org.freedesktop.portal.Screenshot";
const PORTAL_REQUEST_IFACE = "org.freedesktop.portal.Request";
const DBUS_BUS_NAME = "org.freedesktop.DBus";
const DBUS_OBJECT_PATH = "/org/freedesktop/DBus";
const DBUS_IFACE = "org.freedesktop.DBus";

const DEFAULT_TIMEOUT_MS = 10_000;

export interface ParsedDbusMessage {
  type: number; // 1=METHOD_CALL, 2=METHOD_RETURN, 3=ERROR, 4=SIGNAL
  serial: number;
  replySerial?: number;
  path?: string;
  interfaceName?: string;
  member?: string;
  errorName?: string;
  signature?: string;
  littleEndian: boolean;
  body: Buffer;
}

export interface DbusScreenshotOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  parentWindow?: string;
  interactive?: boolean;
  modal?: boolean;
}

export interface DbusScreenshotResult {
  responseCode: number;
  uri?: string;
}

/**
 * Extracts the Unix domain socket path from `$DBUS_SESSION_BUS_ADDRESS`
 * (or falls back to `$XDG_RUNTIME_DIR/bus` when unset).
 */
export function parseDbusSessionAddress(
  address: string | undefined,
  xdgRuntimeDir?: string,
): string | null {
  const raw = address?.trim();
  if (raw) {
    for (const part of raw.split(";")) {
      const trimmed = part.trim();
      if (!trimmed.startsWith("unix:")) {
        continue;
      }
      const params = trimmed.slice(5).split(",");
      for (const kv of params) {
        const eq = kv.indexOf("=");
        if (eq <= 0) {
          continue;
        }
        const key = kv.slice(0, eq);
        const val = kv.slice(eq + 1);
        if (key === "path" && val.length > 0) {
          try {
            return decodeURIComponent(val);
          } catch {
            return val;
          }
        }
      }
    }
    return null;
  }

  const runtimeDir = xdgRuntimeDir?.trim();
  if (runtimeDir) {
    return `${runtimeDir.replace(/\/+$/, "")}/bus`;
  }
  return null;
}

class DbusWriter {
  private readonly chunks: Buffer[] = [];
  private offset = 0;

  align(boundary: number): void {
    const rem = this.offset % boundary;
    if (rem !== 0) {
      const pad = boundary - rem;
      this.chunks.push(Buffer.alloc(pad));
      this.offset += pad;
    }
  }

  writeByte(val: number): void {
    this.chunks.push(Buffer.from([val & 0xff]));
    this.offset += 1;
  }

  writeUInt32(val: number): void {
    this.align(4);
    const b = Buffer.alloc(4);
    b.writeUInt32LE(val >>> 0, 0);
    this.chunks.push(b);
    this.offset += 4;
  }

  writeBoolean(val: boolean): void {
    this.writeUInt32(val ? 1 : 0);
  }

  writeString(val: string): void {
    this.align(4);
    const strBuf = Buffer.from(val, "utf8");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(strBuf.length, 0);
    this.chunks.push(lenBuf, strBuf, Buffer.from([0]));
    this.offset += 4 + strBuf.length + 1;
  }

  writeSignature(sig: string): void {
    const sigBuf = Buffer.from(sig, "utf8");
    this.chunks.push(Buffer.from([sigBuf.length]), sigBuf, Buffer.from([0]));
    this.offset += 1 + sigBuf.length + 1;
  }

  writeBytes(buf: Buffer): void {
    if (buf.length > 0) {
      this.chunks.push(buf);
      this.offset += buf.length;
    }
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

class DbusReader {
  offset = 0;

  constructor(
    private readonly buf: Buffer,
    private readonly littleEndian: boolean,
  ) {}

  get remaining(): number {
    return this.buf.length - this.offset;
  }

  align(boundary: number): void {
    const rem = this.offset % boundary;
    if (rem !== 0) {
      this.offset += boundary - rem;
    }
  }

  readByte(): number {
    const val = this.buf[this.offset] ?? 0;
    this.offset += 1;
    return val;
  }

  readUInt32(): number {
    this.align(4);
    const val = this.littleEndian
      ? this.buf.readUInt32LE(this.offset)
      : this.buf.readUInt32BE(this.offset);
    this.offset += 4;
    return val;
  }

  readString(): string {
    const len = this.readUInt32();
    const str = this.buf.toString("utf8", this.offset, this.offset + len);
    this.offset += len + 1; // trailing NUL
    return str;
  }

  readSignature(): string {
    const len = this.readByte();
    const sig = this.buf.toString("utf8", this.offset, this.offset + len);
    this.offset += len + 1; // trailing NUL
    return sig;
  }

  /** Reads one complete value matching a single D-Bus type signature. */
  readSingleType(sig: string): unknown {
    if (sig.length === 0) {
      return undefined;
    }
    const ch = sig[0];
    switch (ch) {
      case "y":
        return this.readByte();
      case "b":
        return this.readUInt32() !== 0;
      case "n":
      case "q": {
        this.align(2);
        const v = this.littleEndian
          ? this.buf.readUInt16LE(this.offset)
          : this.buf.readUInt16BE(this.offset);
        this.offset += 2;
        return v;
      }
      case "i":
      case "u":
      case "h":
        return this.readUInt32();
      case "x":
      case "t":
      case "d": {
        this.align(8);
        this.offset += 8;
        return undefined;
      }
      case "s":
      case "o":
        return this.readString();
      case "g":
        return this.readSignature();
      case "v": {
        const innerSig = this.readSignature();
        return this.readSingleType(innerSig);
      }
      case "a": {
        const byteLen = this.readUInt32();
        const elemSig = sig.slice(1);
        const elemAlign = alignmentOfType(elemSig);
        this.align(elemAlign);
        const end = this.offset + byteLen;
        if (elemSig.startsWith("{")) {
          const dict: Record<string, unknown> = {};
          const inner = elemSig.slice(1, -1);
          const keySig = inner[0] ?? "s";
          const valSig = inner.slice(1);
          while (this.offset < end) {
            this.align(8);
            const k = String(this.readSingleType(keySig));
            const v = this.readSingleType(valSig);
            dict[k] = v;
          }
          return dict;
        }
        // Skip arbitrary non-dict arrays cleanly by byte length.
        this.offset = end;
        return undefined;
      }
      case "(": {
        this.align(8);
        const inner = sig.slice(1, -1);
        let idx = 0;
        while (idx < inner.length) {
          const next = sliceCompleteType(inner, idx);
          this.readSingleType(next);
          idx += next.length;
        }
        return undefined;
      }
      default:
        return undefined;
    }
  }
}

function alignmentOfType(sig: string): number {
  const ch = sig[0];
  switch (ch) {
    case "y":
    case "g":
    case "v":
      return 1;
    case "n":
    case "q":
      return 2;
    case "b":
    case "i":
    case "u":
    case "h":
    case "s":
    case "o":
    case "a":
      return 4;
    case "x":
    case "t":
    case "d":
    case "(":
    case "{":
      return 8;
    default:
      return 1;
  }
}

function sliceCompleteType(sig: string, start: number): string {
  const ch = sig[start];
  if (ch === "a") {
    const rest = sliceCompleteType(sig, start + 1);
    return `a${rest}`;
  }
  if (ch === "(" || ch === "{") {
    const close = ch === "(" ? ")" : "}";
    let depth = 1;
    let i = start + 1;
    while (i < sig.length && depth > 0) {
      if (sig[i] === ch) depth++;
      else if (sig[i] === close) depth--;
      i++;
    }
    return sig.slice(start, i);
  }
  return ch ?? "";
}

export function buildDbusMethodCall(opts: {
  serial: number;
  destination: string;
  path: string;
  interfaceName: string;
  member: string;
  signature?: string;
  body?: Buffer;
}): Buffer {
  const body = opts.body ?? Buffer.alloc(0);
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

  pushField(1, "o", (w) => w.writeString(opts.path));
  pushField(2, "s", (w) => w.writeString(opts.interfaceName));
  pushField(3, "s", (w) => w.writeString(opts.member));
  pushField(6, "s", (w) => w.writeString(opts.destination));
  if (opts.signature) {
    pushField(8, "g", (w) => w.writeSignature(opts.signature!));
  }

  const fieldsBuf = fields.toBuffer();
  const header = new DbusWriter();
  header.writeByte("l".charCodeAt(0)); // little-endian
  header.writeByte(1); // METHOD_CALL
  header.writeByte(0); // flags
  header.writeByte(1); // protocol version 1
  header.writeUInt32(body.length);
  header.writeUInt32(opts.serial);
  header.writeUInt32(fieldsBuf.length);
  header.writeBytes(fieldsBuf);
  header.align(8);
  header.writeBytes(body);
  return header.toBuffer();
}

export function parseDbusMessage(
  buf: Buffer,
): { message: ParsedDbusMessage; bytesConsumed: number } | null {
  if (buf.length < 16) {
    return null;
  }
  const endian = buf[0];
  const littleEndian = endian === "l".charCodeAt(0);
  if (!littleEndian && endian !== "B".charCodeAt(0)) {
    throw new Error(`Invalid D-Bus endian marker: ${String(endian)}`);
  }

  const type = buf[1] ?? 0;
  const bodyLen = littleEndian ? buf.readUInt32LE(4) : buf.readUInt32BE(4);
  const serial = littleEndian ? buf.readUInt32LE(8) : buf.readUInt32BE(8);
  const fieldsLen = littleEndian ? buf.readUInt32LE(12) : buf.readUInt32BE(12);

  const headerUnpadded = 16 + fieldsLen;
  const headerPadded = headerUnpadded + ((8 - (headerUnpadded % 8)) % 8);
  const totalLen = headerPadded + bodyLen;

  if (buf.length < totalLen) {
    return null;
  }

  const fieldsReader = new DbusReader(
    buf.subarray(16, 16 + fieldsLen),
    littleEndian,
  );
  const message: ParsedDbusMessage = {
    type,
    serial,
    littleEndian,
    body: Buffer.from(buf.subarray(headerPadded, totalLen)),
  };

  while (fieldsReader.remaining > 0) {
    fieldsReader.align(8);
    if (fieldsReader.remaining <= 0) {
      break;
    }
    const code = fieldsReader.readByte();
    const valSig = fieldsReader.readSignature();
    const val = fieldsReader.readSingleType(valSig);
    switch (code) {
      case 1:
        if (typeof val === "string") message.path = val;
        break;
      case 2:
        if (typeof val === "string") message.interfaceName = val;
        break;
      case 3:
        if (typeof val === "string") message.member = val;
        break;
      case 4:
        if (typeof val === "string") message.errorName = val;
        break;
      case 5:
        if (typeof val === "number") message.replySerial = val;
        break;
      case 8:
        if (typeof val === "string") message.signature = val;
        break;
      default:
        break;
    }
  }

  return { message, bytesConsumed: totalLen };
}

function encodeStringArg(value: string): Buffer {
  const w = new DbusWriter();
  w.writeString(value);
  return w.toBuffer();
}

function encodeScreenshotArgs(opts: {
  parentWindow: string;
  handleToken: string;
  interactive: boolean;
  modal: boolean;
}): Buffer {
  const w = new DbusWriter();
  w.writeString(opts.parentWindow);

  const dict = new DbusWriter();
  const addDictString = (key: string, value: string) => {
    dict.align(8);
    dict.writeString(key);
    dict.writeSignature("s");
    dict.writeString(value);
  };
  const addDictBool = (key: string, value: boolean) => {
    dict.align(8);
    dict.writeString(key);
    dict.writeSignature("b");
    dict.writeBoolean(value);
  };

  addDictString("handle_token", opts.handleToken);
  addDictBool("interactive", opts.interactive);
  addDictBool("modal", opts.modal);

  const dictBuf = dict.toBuffer();
  w.writeUInt32(dictBuf.length);
  w.align(8);
  w.writeBytes(dictBuf);
  return w.toBuffer();
}

function decodeSingleStringBody(msg: ParsedDbusMessage): string {
  const r = new DbusReader(msg.body, msg.littleEndian);
  return r.readString();
}

function decodePortalResponseBody(msg: ParsedDbusMessage): DbusScreenshotResult {
  const r = new DbusReader(msg.body, msg.littleEndian);
  const responseCode = r.readUInt32();
  const dict = r.readSingleType("a{sv}") as Record<string, unknown> | undefined;
  const uri = typeof dict?.uri === "string" ? dict.uri : undefined;
  return { responseCode, ...(uri ? { uri } : {}) };
}

/**
 * Calls `org.freedesktop.portal.Screenshot.Screenshot` over a single persistent
 * D-Bus session socket so the unicast `org.freedesktop.portal.Request::Response`
 * signal is delivered directly back to this caller.
 */
export async function callScreenshotPortalViaDbus(
  options: DbusScreenshotOptions = {},
): Promise<DbusScreenshotResult> {
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const socketPath = parseDbusSessionAddress(
    env.DBUS_SESSION_BUS_ADDRESS,
    env.XDG_RUNTIME_DIR,
  );
  if (!socketPath) {
    throw new CaptureError(
      "failed",
      "Could not resolve DBUS_SESSION_BUS_ADDRESS Unix socket path",
    );
  }

  const uid =
    typeof process.getuid === "function" ? String(process.getuid()) : "1000";
  const uidHex = Buffer.from(uid, "ascii").toString("hex");
  const handleToken = `tuxselect_${randomBytes(6).toString("hex")}`;

  return new Promise<DbusScreenshotResult>((resolve, reject) => {
    let settled = false;
    let authDone = false;
    let authBuf = "";
    let wireBuf = Buffer.alloc(0);
    let nextSerial = 1;
    let expectedRequestPath: string | null = null;
    const pendingReplies = new Map<
      number,
      { resolve: (msg: ParsedDbusMessage) => void; reject: (err: Error) => void }
    >();
    const bufferedSignals: ParsedDbusMessage[] = [];

    const socket = net.createConnection({ path: socketPath });
    const timer = setTimeout(() => {
      fail(
        new CaptureError(
          "failed",
          `Wayland screenshot portal timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
    };

    const succeed = (result: DbusScreenshotResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      for (const pending of pendingReplies.values()) {
        pending.reject(
          err instanceof Error ? err : new Error(String(err)),
        );
      }
      pendingReplies.clear();
      cleanup();
      reject(
        err instanceof CaptureError
          ? err
          : new CaptureError(
              "failed",
              err instanceof Error ? err.message : String(err),
              err instanceof Error ? { cause: err } : undefined,
            ),
      );
    };

    const sendCall = (opts: {
      destination: string;
      path: string;
      interfaceName: string;
      member: string;
      signature?: string;
      body?: Buffer;
    }): Promise<ParsedDbusMessage> => {
      const serial = nextSerial++;
      const payload = buildDbusMethodCall({ ...opts, serial });
      return new Promise<ParsedDbusMessage>((res, rej) => {
        pendingReplies.set(serial, { resolve: res, reject: rej });
        socket.write(payload);
      });
    };

    const tryConsumeSignal = (msg: ParsedDbusMessage): boolean => {
      if (
        msg.type !== 4 ||
        msg.interfaceName !== PORTAL_REQUEST_IFACE ||
        msg.member !== "Response"
      ) {
        return false;
      }
      if (expectedRequestPath && msg.path !== expectedRequestPath) {
        return false;
      }
      if (!expectedRequestPath && !msg.path?.endsWith(`/${handleToken}`)) {
        return false;
      }
      try {
        succeed(decodePortalResponseBody(msg));
      } catch (err) {
        fail(err);
      }
      return true;
    };

    const runProtocol = async () => {
      const helloReply = await sendCall({
        destination: DBUS_BUS_NAME,
        path: DBUS_OBJECT_PATH,
        interfaceName: DBUS_IFACE,
        member: "Hello",
      });
      const uniqueName = decodeSingleStringBody(helloReply);
      const senderPathSegment = uniqueName.replace(/^:/, "").replace(/\./g, "_");
      expectedRequestPath = `/org/freedesktop/portal/desktop/request/${senderPathSegment}/${handleToken}`;

      await sendCall({
        destination: DBUS_BUS_NAME,
        path: DBUS_OBJECT_PATH,
        interfaceName: DBUS_IFACE,
        member: "AddMatch",
        signature: "s",
        body: encodeStringArg(
          `type='signal',interface='${PORTAL_REQUEST_IFACE}',member='Response',path='${expectedRequestPath}'`,
        ),
      });

      const screenshotReply = await sendCall({
        destination: PORTAL_BUS_NAME,
        path: PORTAL_OBJECT_PATH,
        interfaceName: PORTAL_SCREENSHOT_IFACE,
        member: "Screenshot",
        signature: "sa{sv}",
        body: encodeScreenshotArgs({
          parentWindow: options.parentWindow ?? "",
          handleToken,
          interactive: options.interactive ?? false,
          modal: options.modal ?? false,
        }),
      });

      const actualPath = decodeSingleStringBody(screenshotReply);
      if (actualPath) {
        expectedRequestPath = actualPath;
      }
      for (const sig of bufferedSignals) {
        if (tryConsumeSignal(sig)) {
          return;
        }
      }
    };

    socket.on("connect", () => {
      // D-Bus SASL requires a leading NUL byte followed by AUTH EXTERNAL <uid-hex>\r\n
      socket.write(`\0AUTH EXTERNAL ${uidHex}\r\n`);
    });

    socket.on("data", (chunk: Buffer) => {
      if (settled) return;

      if (!authDone) {
        authBuf += chunk.toString("ascii");
        const lineEnd = authBuf.indexOf("\r\n");
        if (lineEnd === -1) {
          return;
        }
        const authLine = authBuf.slice(0, lineEnd);
        const leftoverStr = authBuf.slice(lineEnd + 2);
        if (!authLine.startsWith("OK ")) {
          fail(
            new CaptureError(
              "failed",
              `D-Bus SASL auth rejected: ${authLine}`,
            ),
          );
          return;
        }
        authDone = true;
        socket.write("BEGIN\r\n");
        if (leftoverStr.length > 0) {
          wireBuf = Buffer.from(leftoverStr, "binary");
        }
        void runProtocol().catch(fail);
        if (wireBuf.length === 0) {
          return;
        }
      } else {
        wireBuf = Buffer.concat([wireBuf, chunk]);
      }

      try {
        while (wireBuf.length > 0 && !settled) {
          const parsed = parseDbusMessage(wireBuf);
          if (!parsed) {
            break;
          }
          wireBuf = wireBuf.subarray(parsed.bytesConsumed);
          const msg = parsed.message;

          if ((msg.type === 2 || msg.type === 3) && msg.replySerial !== undefined) {
            const pending = pendingReplies.get(msg.replySerial);
            if (pending) {
              pendingReplies.delete(msg.replySerial);
              if (msg.type === 3) {
                pending.reject(
                  new CaptureError(
                    "failed",
                    `D-Bus error ${msg.errorName ?? "unknown"}`,
                  ),
                );
              } else {
                pending.resolve(msg);
              }
            }
          } else if (msg.type === 4) {
            bufferedSignals.push(msg);
            tryConsumeSignal(msg);
          }
        }
      } catch (err) {
        fail(err);
      }
    });

    socket.on("error", (err) => fail(err));
    socket.on("close", () => {
      if (!settled) {
        fail(new CaptureError("failed", "D-Bus session socket closed early"));
      }
    });
  });
}
