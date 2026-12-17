import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";

export type IpcCommand = "trigger" | "settings" | "ping";

export interface IpcSocketServer {
  close(): Promise<void>;
}

const SOCKET_FILENAME = "tux-select.sock";
const VALID_COMMANDS = new Set<IpcCommand>(["trigger", "settings", "ping"]);
const MAX_COMMAND_BYTES = 1024;
const PROBE_TIMEOUT_MS = 300;
const DEFAULT_SEND_TIMEOUT_MS = 1000;

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function isValidCommand(value: string): value is IpcCommand {
  return VALID_COMMANDS.has(value as IpcCommand);
}

function isWindowsNamedPipe(socketPath: string): boolean {
  return /^\\\\\.\\pipe\\/i.test(socketPath);
}

function sanitizePipeSuffix(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "_");
  return cleaned.length > 0 ? cleaned : "user";
}

/**
 * Resolves the per-user IPC endpoint:
 * - Windows: Named pipe `\\.\pipe\tux-select-<username>`
 * - Linux/Unix: `$XDG_RUNTIME_DIR/tux-select.sock` or `/tmp/tux-select-<uid>.sock`
 */
export function getSocketPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    const user = sanitizePipeSuffix(env.USERNAME?.trim() || "user");
    return `\\\\.\\pipe\\tux-select-${user}`;
  }
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim();
  if (runtimeDir) {
    return join(runtimeDir, SOCKET_FILENAME);
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return `/tmp/tux-select-${uid}.sock`;
}

async function probeSocketAlive(socketPath: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const client = createConnection({ path: socketPath });

    const finish = (alive: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolve(alive);
    };

    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
    client.once("connect", () => finish(true));
    client.once("error", () => finish(false));
  });
}

async function prepareSocketPath(socketPath: string): Promise<void> {
  if (isWindowsNamedPipe(socketPath)) {
    const alive = await probeSocketAlive(socketPath);
    if (alive) {
      throw new Error(`IPC pipe is already in use: ${socketPath}`);
    }
    return;
  }

  await mkdir(dirname(socketPath), { recursive: true });

  let existingStat;
  try {
    existingStat = await lstat(socketPath);
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return;
    }
    throw error;
  }

  if (existingStat.isDirectory()) {
    throw new Error(`IPC socket path points to a directory: ${socketPath}`);
  }

  if (existingStat.isSocket()) {
    const alive = await probeSocketAlive(socketPath);
    if (alive) {
      throw new Error(`IPC socket is already in use: ${socketPath}`);
    }
  }

  try {
    await unlink(socketPath);
  } catch (error) {
    if (!isErrnoException(error) || error.code !== "ENOENT") {
      throw error;
    }
  }
}

/**
 * Starts a local Unix domain socket server with `0o600` permissions, cleaning
 * any stale leftover socket file before binding while refusing to displace a
 * live daemon socket.
 */
export async function createIpcSocketServer(
  socketPath: string,
  onCommand: (cmd: IpcCommand) => void,
): Promise<IpcSocketServer> {
  if (!socketPath.trim()) {
    throw new RangeError("socketPath must be a non-empty string");
  }

  await prepareSocketPath(socketPath);

  const activeSockets = new Set<Socket>();

  const server = createServer((socket) => {
    activeSockets.add(socket);
    socket.on("close", () => {
      activeSockets.delete(socket);
    });
    socket.on("error", () => {
      // Ignore client disconnect errors (e.g., EPIPE / ECONNRESET).
    });

    let buffer = "";
    let handled = false;

    const handleRawPayload = (raw: string) => {
      if (handled) {
        return;
      }
      const line = raw.split(/\r?\n/, 1)[0]?.trim() ?? "";
      if (!line) {
        return;
      }
      handled = true;

      if (isValidCommand(line)) {
        try {
          onCommand(line);
        } finally {
          if (!socket.destroyed) {
            socket.end("ok\n");
          }
        }
      } else if (!socket.destroyed) {
        socket.end("error\n");
      }
    };

    socket.on("data", (chunk) => {
      if (handled) {
        return;
      }
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_COMMAND_BYTES) {
        handled = true;
        socket.destroy();
        return;
      }
      if (buffer.includes("\n")) {
        handleRawPayload(buffer);
      }
    });

    socket.on("end", () => {
      handleRawPayload(buffer);
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(socketPath);
  });

  if (!isWindowsNamedPipe(socketPath)) {
    try {
      await chmod(socketPath, 0o600);
    } catch (error) {
      for (const socket of activeSockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      await unlink(socketPath).catch(() => {});
      throw error;
    }
  }

  let closePromise: Promise<void> | null = null;

  return {
    close(): Promise<void> {
      if (closePromise) {
        return closePromise;
      }

      closePromise = (async () => {
        for (const socket of activeSockets) {
          socket.destroy();
        }
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
        if (!isWindowsNamedPipe(socketPath)) {
          await unlink(socketPath).catch((error) => {
            if (!isErrnoException(error) || error.code !== "ENOENT") {
              throw error;
            }
          });
        }
      })();

      return closePromise;
    },
  };
}

/**
 * Sends a single IPC command to a running daemon over `socketPath`.
 * Resolves to `true` when acknowledged, or `false` cleanly if no daemon is
 * listening or the request times out.
 */
export async function sendIpcCommand(
  socketPath: string,
  cmd: IpcCommand,
  timeoutMs = DEFAULT_SEND_TIMEOUT_MS,
): Promise<boolean> {
  if (!socketPath.trim() || !isValidCommand(cmd)) {
    return false;
  }

  const effectiveTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_SEND_TIMEOUT_MS;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let responseBuffer = "";
    const client = createConnection({ path: socketPath });

    const finish = (ok: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolve(ok);
    };

    const timer = setTimeout(() => finish(false), effectiveTimeout);

    client.once("connect", () => {
      client.write(`${cmd}\n`);
    });

    client.on("data", (chunk) => {
      responseBuffer += chunk.toString("utf8");
      if (responseBuffer.length > MAX_COMMAND_BYTES) {
        finish(false);
        return;
      }
      if (responseBuffer.includes("\n")) {
        const line = responseBuffer.split(/\r?\n/, 1)[0]?.trim();
        finish(line === "ok");
      }
    });

    client.once("end", () => {
      finish(responseBuffer.trim() === "ok");
    });
    client.once("close", () => finish(false));
    client.once("error", () => finish(false));
  });
}
