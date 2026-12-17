import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SERVICE_NAME = "tux-select";
const STT_ACCOUNT_NAME = "stt-api-key";
const STT_KEY_LABEL = "Tux Select STT API Key";
const SECRET_TOOL_TIMEOUT_MS = 2000;

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface SecretStore {
  getSttApiKey(): Promise<string | null>;
  setSttApiKey(key: string | null): Promise<void>;
  hasSttApiKey(): Promise<boolean>;
}

export interface SecretStoreDeps {
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  safeStorage?: SafeStorageAdapter;
  runSecretTool?: (args: string[], stdinText?: string) => Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>;
}

function resolveFallbackKeyPath(deps?: SecretStoreDeps): string {
  const env = deps?.env ?? process.env;
  const platform = deps?.platform ?? process.platform;
  const homeDir = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();

  if (deps?.configDir?.trim()) {
    return path.join(deps.configDir.trim(), "stt-api-key.enc");
  }

  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    const baseDir =
      appData && appData.length > 0
        ? appData
        : path.win32.join(homeDir, "AppData", "Roaming");
    return path.win32.join(baseDir, "tux-select", "stt-api-key.enc");
  }

  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const baseConfigDir = path.join(
    xdgConfigHome && xdgConfigHome.length > 0
      ? xdgConfigHome
      : path.join(homeDir, ".config"),
    "tux-select",
  );
  return path.join(baseConfigDir, "stt-api-key.enc");
}

async function defaultRunSecretTool(
  args: string[],
  stdinText?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("secret-tool", args, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(new Error("secret-tool timed out"));
    }, SECRET_TOOL_TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });

    if (stdinText !== undefined) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

/**
 * Stores and retrieves the STT API key using the Linux Secret Service (`secret-tool`)
 * when available, falling back to Electron `safeStorage`-encrypted `0o600` storage.
 */
export function createSecretStore(deps: SecretStoreDeps = {}): SecretStore {
  const platform = deps.platform ?? process.platform;
  const useSecretTool = platform === "linux";
  const runSecretTool = deps.runSecretTool ?? defaultRunSecretTool;
  const fallbackPath = resolveFallbackKeyPath(deps);

  async function readFallback(): Promise<string | null> {
    if (!deps.safeStorage?.isEncryptionAvailable()) {
      return null;
    }
    try {
      const encrypted = await readFile(fallbackPath);
      const decrypted = deps.safeStorage.decryptString(encrypted).trim();
      return decrypted.length > 0 ? decrypted : null;
    } catch {
      return null;
    }
  }

  async function writeFallback(key: string | null): Promise<boolean> {
    if (key === null) {
      await rm(fallbackPath, { force: true }).catch(() => {});
      return true;
    }
    if (!deps.safeStorage?.isEncryptionAvailable()) {
      return false;
    }
    const encrypted = deps.safeStorage.encryptString(key);
    await mkdir(path.dirname(fallbackPath), { recursive: true, mode: 0o700 });
    await writeFile(fallbackPath, encrypted, { mode: 0o600 });
    if (platform !== "win32") {
      await chmod(fallbackPath, 0o600);
    }
    return true;
  }

  return {
    async getSttApiKey(): Promise<string | null> {
      if (useSecretTool) {
        try {
          const res = await runSecretTool([
            "lookup",
            "service",
            SERVICE_NAME,
            "account",
            STT_ACCOUNT_NAME,
          ]);
          if (res.code === 0) {
            const val = res.stdout.trim();
            if (val.length > 0) {
              return val;
            }
          }
        } catch {
          // Fall back to safeStorage file below when secret-tool is unavailable.
        }
      }
      return readFallback();
    },

    async setSttApiKey(key: string | null): Promise<void> {
      const normalized = key?.trim() ?? "";
      if (normalized.length === 0) {
        let clearedKeyring = false;
        if (useSecretTool) {
          try {
            const res = await runSecretTool([
              "clear",
              "service",
              SERVICE_NAME,
              "account",
              STT_ACCOUNT_NAME,
            ]);
            clearedKeyring = res.code === 0 || res.code === 1;
          } catch {
            clearedKeyring = false;
          }
        }
        await writeFallback(null);
        if (!clearedKeyring && !deps.safeStorage?.isEncryptionAvailable()) {
          return;
        }
        return;
      }

      if (useSecretTool) {
        try {
          const res = await runSecretTool(
            [
              "store",
              `--label=${STT_KEY_LABEL}`,
              "service",
              SERVICE_NAME,
              "account",
              STT_ACCOUNT_NAME,
            ],
            normalized,
          );
          if (res.code === 0) {
            await writeFallback(null);
            return;
          }
        } catch {
          // Fall through to safeStorage fallback.
        }
      }

      const stored = await writeFallback(normalized);
      if (!stored) {
        throw new Error(
          platform === "win32"
            ? "Windows safeStorage encryption is unavailable to store the STT API key."
            : "No Linux keyring (secret-tool) or safeStorage encryption is available to store the STT API key.",
        );
      }
    },

    async hasSttApiKey(): Promise<boolean> {
      const key = await this.getSttApiKey();
      return key !== null && key.length > 0;
    },
  };
}
