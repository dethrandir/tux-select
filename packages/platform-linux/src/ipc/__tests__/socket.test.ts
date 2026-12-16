import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createIpcSocketServer,
  getSocketPath,
  sendIpcCommand,
  type IpcCommand,
} from "../socket.js";

describe("ipc unix socket", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "tux-select-ipc-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("resolves socket path from XDG_RUNTIME_DIR with /tmp/tux-select-<uid>.sock fallback", () => {
    expect(getSocketPath({ XDG_RUNTIME_DIR: "/run/user/1000" })).toBe(
      "/run/user/1000/tux-select.sock",
    );

    const uid = process.getuid?.() ?? 0;
    expect(getSocketPath({})).toBe(`/tmp/tux-select-${uid}.sock`);
    expect(getSocketPath({ XDG_RUNTIME_DIR: "   " })).toBe(
      `/tmp/tux-select-${uid}.sock`,
    );
  });

  it("delivers trigger, settings, and ping commands over a real Unix socket with 0600 permissions", async () => {
    const socketPath = join(tempDir, "nested", "tux-select.sock");
    const received: IpcCommand[] = [];
    const server = await createIpcSocketServer(socketPath, (cmd) => {
      received.push(cmd);
    });

    try {
      const socketStat = await stat(socketPath);
      expect(socketStat.isSocket()).toBe(true);
      expect(socketStat.mode & 0o777).toBe(0o600);

      expect(await sendIpcCommand(socketPath, "trigger")).toBe(true);
      expect(await sendIpcCommand(socketPath, "settings")).toBe(true);
      expect(await sendIpcCommand(socketPath, "ping")).toBe(true);

      expect(received).toEqual(["trigger", "settings", "ping"]);
    } finally {
      await server.close();
      await server.close(); // idempotent close
    }

    await expect(stat(socketPath)).rejects.toThrow();
  });

  it("cleans up a stale socket file on startup before binding", async () => {
    const socketPath = join(tempDir, "stale.sock");

    // Simulate a leftover stale socket file from a crashed process.
    await writeFile(socketPath, "stale", "utf8");

    const received: IpcCommand[] = [];
    const server = await createIpcSocketServer(socketPath, (cmd) => {
      received.push(cmd);
    });

    try {
      expect(await sendIpcCommand(socketPath, "trigger")).toBe(true);
      expect(received).toEqual(["trigger"]);
    } finally {
      await server.close();
    }
  });

  it("cleans up a real dead Unix socket (ECONNREFUSED) after SIGKILL crash", async () => {
    const socketPath = join(tempDir, "crashed.sock");

    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          "-e",
          `const net = require("node:net"); const s = net.createServer(); s.listen(${JSON.stringify(socketPath)}, () => process.stdout.write("ready\\n"));`,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );

      child.once("error", reject);
      child.stdout.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("ready")) {
          child.kill("SIGKILL");
        }
      });
      child.once("exit", () => resolve());
    });

    const staleStat = await stat(socketPath);
    expect(staleStat.isSocket()).toBe(true);
    expect(await sendIpcCommand(socketPath, "ping")).toBe(false);

    const received: IpcCommand[] = [];
    const server = await createIpcSocketServer(socketPath, (cmd) => {
      received.push(cmd);
    });

    try {
      expect(await sendIpcCommand(socketPath, "settings")).toBe(true);
      expect(received).toEqual(["settings"]);
    } finally {
      await server.close();
    }
  });

  it("refuses to unlink an already-running daemon socket", async () => {
    const socketPath = join(tempDir, "live.sock");
    const server1 = await createIpcSocketServer(socketPath, vi.fn());

    try {
      await expect(
        createIpcSocketServer(socketPath, vi.fn()),
      ).rejects.toThrow();
    } finally {
      await server1.close();
    }
  });

  it("returns false cleanly when no daemon is listening or socket times out", async () => {
    const missingSocket = join(tempDir, "missing.sock");
    expect(await sendIpcCommand(missingSocket, "ping")).toBe(false);

    // Stale regular file / non-listening path also returns false without throwing.
    const deadSocket = join(tempDir, "dead.sock");
    await writeFile(deadSocket, "", "utf8");
    expect(await sendIpcCommand(deadSocket, "trigger")).toBe(false);

    // Unresponsive server triggers timeout and returns false cleanly.
    const silentSocket = join(tempDir, "silent.sock");
    const silentServer = createServer(() => {
      // Intentionally ignore data and never respond or close.
    });
    await new Promise<void>((resolve) => {
      silentServer.listen(silentSocket, () => resolve());
    });

    try {
      expect(await sendIpcCommand(silentSocket, "ping", 80)).toBe(false);
    } finally {
      silentServer.close();
    }
  });
});
