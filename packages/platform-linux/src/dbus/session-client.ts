import { randomBytes } from "node:crypto";
import net from "node:net";

export const DBUS_BUS_NAME = "org.freedesktop.DBus";
export const DBUS_OBJECT_PATH = "/org/freedesktop/DBus";
export const DBUS_IFACE = "org.freedesktop.DBus";
export const PORTAL_BUS_NAME = "org.freedesktop.portal.Desktop";
export const PORTAL_OBJECT_PATH = "/org/freedesktop/portal/desktop";
export const PORTAL_REQUEST_IFACE = "org.freedesktop.portal.Request";
export const PORTAL_SESSION_IFACE = "org.freedesktop.portal.Session";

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

export interface PortalResponse {
  responseCode: number;
  results: Record<string, unknown>;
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

export class DbusWriter {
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

  /** Writes a `a{sv}` dictionary of string/boolean values with proper D-Bus alignment. */
  writeStringVariantDict(entries: Record<string, string | boolean>): void {
    const dict = new DbusWriter();
    for (const [key, value] of Object.entries(entries)) {
      dict.align(8);
      dict.writeString(key);
      if (typeof value === "boolean") {
        dict.writeSignature("b");
        dict.writeBoolean(value);
      } else {
        dict.writeSignature("s");
        dict.writeString(value);
      }
    }
    const dictBuf = dict.toBuffer();
    this.writeUInt32(dictBuf.length);
    this.align(8);
    this.writeBytes(dictBuf);
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

export class DbusReader {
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

  readUInt64(): bigint {
    this.align(8);
    const val = this.littleEndian
      ? this.buf.readBigUInt64LE(this.offset)
      : this.buf.readBigUInt64BE(this.offset);
    this.offset += 8;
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
        return this.readUInt64();
      case "d": {
        this.align(8);
        const v = this.littleEndian
          ? this.buf.readDoubleLE(this.offset)
          : this.buf.readDoubleBE(this.offset);
        this.offset += 8;
        return v;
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
        const items: unknown[] = [];
        while (this.offset < end) {
          items.push(this.readSingleType(elemSig));
        }
        this.offset = end;
        return items;
      }
      case "(": {
        this.align(8);
        const inner = sig.slice(1, -1);
        const fields: unknown[] = [];
        let idx = 0;
        while (idx < inner.length) {
          const next = sliceCompleteType(inner, idx);
          fields.push(this.readSingleType(next));
          idx += next.length;
        }
        return fields;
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

export function encodeStringArg(value: string): Buffer {
  const w = new DbusWriter();
  w.writeString(value);
  return w.toBuffer();
}

export function decodeSingleStringBody(msg: ParsedDbusMessage): string {
  const r = new DbusReader(msg.body, msg.littleEndian);
  return r.readString();
}

export function decodePortalResponseBody(msg: ParsedDbusMessage): PortalResponse {
  const r = new DbusReader(msg.body, msg.littleEndian);
  const responseCode = r.readUInt32();
  const dict = r.readSingleType("a{sv}") as Record<string, unknown> | undefined;
  return {
    responseCode,
    results: dict ?? {},
  };
}

export function randomHandleToken(prefix = "tuxselect"): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

/**
 * Persistent zero-dependency pure-TS D-Bus session bus client over Unix domain socket.
 * Handles SASL `AUTH EXTERNAL`, `Hello`, method calls, `AddMatch`, signal subscriptions,
 * and XDG Desktop Portal `Request::Response` correlation.
 */
export class DbusSessionClient {
  private readonly socket: net.Socket;
  private nextSerial = 1;
  private closed = false;
  private wireBuf: Buffer = Buffer.alloc(0);
  private readonly pendingReplies = new Map<
    number,
    { resolve: (msg: ParsedDbusMessage) => void; reject: (err: Error) => void }
  >();
  private readonly signalListeners = new Set<(msg: ParsedDbusMessage) => void>();
  private readonly closeListeners = new Set<(err?: Error) => void>();

  public uniqueName = "";
  public senderPathSegment = "";

  private constructor(socket: net.Socket) {
    this.socket = socket;
  }

  static async connect(options: {
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
  } = {}): Promise<DbusSessionClient> {
    const env = options.env ?? process.env;
    const timeoutMs = options.timeoutMs ?? 10_000;
    const socketPath = parseDbusSessionAddress(
      env.DBUS_SESSION_BUS_ADDRESS,
      env.XDG_RUNTIME_DIR,
    );
    if (!socketPath) {
      throw new Error(
        "Could not resolve DBUS_SESSION_BUS_ADDRESS Unix socket path",
      );
    }

    const uid =
      typeof process.getuid === "function" ? String(process.getuid()) : "1000";
    const uidHex = Buffer.from(uid, "ascii").toString("hex");

    const socket = net.createConnection({ path: socketPath });
    const client = new DbusSessionClient(socket);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let authBuf = "";

      const timer = setTimeout(() => {
        failConnect(new Error(`D-Bus connection timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const failConnect = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(err);
      };

      const onConnect = () => {
        socket.write(`\0AUTH EXTERNAL ${uidHex}\r\n`);
      };

      const onAuthData = (chunk: Buffer) => {
        if (settled) return;
        authBuf += chunk.toString("ascii");
        const lineEnd = authBuf.indexOf("\r\n");
        if (lineEnd === -1) {
          return;
        }
        const authLine = authBuf.slice(0, lineEnd);
        const leftoverStr = authBuf.slice(lineEnd + 2);
        if (!authLine.startsWith("OK ")) {
          failConnect(new Error(`D-Bus SASL auth rejected: ${authLine}`));
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket.removeListener("data", onAuthData);
        socket.removeListener("error", failConnect);
        socket.removeListener("close", onEarlyClose);

        socket.write("BEGIN\r\n");
        client.attachWireHandlers(
          leftoverStr.length > 0 ? Buffer.from(leftoverStr, "binary") : undefined,
        );
        resolve();
      };

      const onEarlyClose = () => {
        failConnect(new Error("D-Bus session socket closed during SASL auth"));
      };

      socket.once("connect", onConnect);
      socket.on("data", onAuthData);
      socket.once("error", failConnect);
      socket.once("close", onEarlyClose);
    });

    const helloReply = await client.call(
      {
        destination: DBUS_BUS_NAME,
        path: DBUS_OBJECT_PATH,
        interfaceName: DBUS_IFACE,
        member: "Hello",
      },
      timeoutMs,
    );
    client.uniqueName = decodeSingleStringBody(helloReply);
    client.senderPathSegment = client.uniqueName
      .replace(/^:/, "")
      .replace(/\./g, "_");

    return client;
  }

  private attachWireHandlers(initialLeftover?: Buffer): void {
    if (initialLeftover && initialLeftover.length > 0) {
      this.wireBuf = initialLeftover;
    }

    this.socket.on("data", (chunk: Buffer) => {
      if (this.closed) return;
      this.wireBuf = Buffer.concat([this.wireBuf, chunk]);
      this.drainWireBuffer();
    });

    this.socket.on("error", (err) => {
      this.failAll(err);
    });

    this.socket.on("close", () => {
      this.failAll(new Error("D-Bus session socket closed"));
    });

    if (this.wireBuf.length > 0) {
      this.drainWireBuffer();
    }
  }

  private drainWireBuffer(): void {
    try {
      while (this.wireBuf.length > 0 && !this.closed) {
        const parsed = parseDbusMessage(this.wireBuf);
        if (!parsed) {
          break;
        }
        this.wireBuf = this.wireBuf.subarray(parsed.bytesConsumed);
        const msg = parsed.message;

        if ((msg.type === 2 || msg.type === 3) && msg.replySerial !== undefined) {
          const pending = this.pendingReplies.get(msg.replySerial);
          if (pending) {
            this.pendingReplies.delete(msg.replySerial);
            if (msg.type === 3) {
              let detail = msg.errorName ?? "unknown";
              try {
                if (msg.body.length > 4) {
                  const text = decodeSingleStringBody(msg);
                  if (text) {
                    detail = `${detail}: ${text}`;
                  }
                }
              } catch {
                // Ignore non-string error bodies
              }
              pending.reject(new Error(`D-Bus error ${detail}`));
            } else {
              pending.resolve(msg);
            }
          }
        } else if (msg.type === 4) {
          for (const listener of [...this.signalListeners]) {
            try {
              listener(msg);
            } catch {
              // Isolate signal handler errors
            }
          }
        }
      }
    } catch (err) {
      this.failAll(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private failAll(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pendingReplies.values()) {
      pending.reject(err);
    }
    this.pendingReplies.clear();
    for (const listener of [...this.closeListeners]) {
      try {
        listener(err);
      } catch {
        // Ignore close listener errors
      }
    }
    this.closeListeners.clear();
    this.signalListeners.clear();
    this.socket.removeAllListeners();
    this.socket.destroy();
  }

  expectedPortalRequestPath(handleToken: string): string {
    return `/org/freedesktop/portal/desktop/request/${this.senderPathSegment}/${handleToken}`;
  }

  call(
    opts: {
      destination: string;
      path: string;
      interfaceName: string;
      member: string;
      signature?: string;
      body?: Buffer;
    },
    timeoutMs = 10_000,
  ): Promise<ParsedDbusMessage> {
    if (this.closed) {
      return Promise.reject(new Error("D-Bus client is closed"));
    }
    const serial = this.nextSerial++;
    const payload = buildDbusMethodCall({ ...opts, serial });
    return new Promise<ParsedDbusMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(serial);
        reject(
          new Error(
            `D-Bus call ${opts.interfaceName}.${opts.member} timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);

      this.pendingReplies.set(serial, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.socket.write(payload);
    });
  }

  async addMatch(rule: string, timeoutMs = 5_000): Promise<void> {
    await this.call(
      {
        destination: DBUS_BUS_NAME,
        path: DBUS_OBJECT_PATH,
        interfaceName: DBUS_IFACE,
        member: "AddMatch",
        signature: "s",
        body: encodeStringArg(rule),
      },
      timeoutMs,
    );
  }

  onSignal(listener: (msg: ParsedDbusMessage) => void): () => void {
    this.signalListeners.add(listener);
    return () => {
      this.signalListeners.delete(listener);
    };
  }

  onClose(listener: (err?: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  /**
   * Executes a portal method returning an object path `o` and waits for the
   * matching unicast `org.freedesktop.portal.Request::Response` signal.
   */
  async callPortalRequest(opts: {
    interfaceName: string;
    member: string;
    signature: string;
    body: Buffer;
    handleToken: string;
    timeoutMs?: number;
  }): Promise<PortalResponse> {
    const timeoutMs = opts.timeoutMs ?? 15_000;
    let expectedPath = this.expectedPortalRequestPath(opts.handleToken);
    const buffered: ParsedDbusMessage[] = [];

    return new Promise<PortalResponse>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `Portal request ${opts.interfaceName}.${opts.member} timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);

      const unsubSignal = this.onSignal((msg) => {
        if (settled) return;
        if (!tryConsume(msg)) {
          buffered.push(msg);
        }
      });

      const unsubClose = this.onClose((err) => {
        if (settled) return;
        cleanup();
        reject(err ?? new Error("D-Bus session socket closed"));
      });

      const cleanup = () => {
        settled = true;
        clearTimeout(timer);
        unsubSignal();
        unsubClose();
      };

      const tryConsume = (msg: ParsedDbusMessage): boolean => {
        if (
          msg.type !== 4 ||
          msg.interfaceName !== PORTAL_REQUEST_IFACE ||
          msg.member !== "Response"
        ) {
          return false;
        }
        if (
          msg.path !== expectedPath &&
          !msg.path?.endsWith(`/${opts.handleToken}`)
        ) {
          return false;
        }
        try {
          const decoded = decodePortalResponseBody(msg);
          cleanup();
          resolve(decoded);
        } catch (err) {
          cleanup();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
        return true;
      };

      void this.call(
        {
          destination: PORTAL_BUS_NAME,
          path: PORTAL_OBJECT_PATH,
          interfaceName: opts.interfaceName,
          member: opts.member,
          signature: opts.signature,
          body: opts.body,
        },
        timeoutMs,
      )
        .then((reply) => {
          if (settled) return;
          const actualPath = decodeSingleStringBody(reply);
          if (actualPath) {
            expectedPath = actualPath;
          }
          for (const sig of buffered) {
            if (tryConsume(sig)) {
              return;
            }
          }
        })
        .catch((err) => {
          if (settled) return;
          cleanup();
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pendingReplies.values()) {
      pending.reject(new Error("D-Bus client closed"));
    }
    this.pendingReplies.clear();
    this.signalListeners.clear();
    this.closeListeners.clear();
    this.socket.removeAllListeners();
    this.socket.destroy();
  }
}
