import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type AppConfig,
  type ConfigPatch,
  createAppConfigSchema,
  createDefaultConfig,
  type DeepPartial,
} from "./schema.js";

export type { ConfigPatch };

export interface ConfigStoreOptions {
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeConfig(
  current: AppConfig,
  patch: ConfigPatch,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...current };

  for (const [key, patchValue] of Object.entries(patch)) {
    if (patchValue === undefined) {
      continue;
    }
    if (patchValue === null) {
      delete result[key];
      continue;
    }

    const currentValue = result[key];
    if (isPlainObject(patchValue) && isPlainObject(currentValue)) {
      const nested: Record<string, unknown> = { ...currentValue };
      for (const [nestedKey, nestedValue] of Object.entries(patchValue)) {
        if (nestedValue === undefined) {
          continue;
        }
        if (nestedValue === null) {
          delete nested[nestedKey];
        } else {
          nested[nestedKey] = nestedValue;
        }
      }
      result[key] = nested;
    } else {
      result[key] = patchValue;
    }
  }

  return result;
}

export function resolveConfigPath(options?: ConfigStoreOptions): string {
  if (options?.configPath) {
    return path.resolve(options.configPath);
  }

  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const homeDir =
    options?.homeDir ||
    env.HOME?.trim() ||
    env.USERPROFILE?.trim() ||
    os.homedir();

  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    const baseDir =
      appData && appData.length > 0
        ? appData
        : path.win32.join(homeDir, "AppData", "Roaming");
    return path.win32.join(baseDir, "tux-select", "config.json");
  }

  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const baseDir =
    xdgConfigHome && xdgConfigHome.length > 0
      ? xdgConfigHome
      : path.join(homeDir, ".config");

  return path.join(baseDir, "tux-select", "config.json");
}

export class ConfigStore {
  private readonly configPath: string;
  private readonly homeDir: string;
  private readonly platform: NodeJS.Platform;
  private readonly schema: ReturnType<typeof createAppConfigSchema>;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(options?: ConfigStoreOptions) {
    const env = options?.env ?? process.env;
    this.platform = options?.platform ?? process.platform;
    this.homeDir =
      options?.homeDir ||
      env.HOME?.trim() ||
      env.USERPROFILE?.trim() ||
      os.homedir();
    this.configPath = resolveConfigPath({
      ...options,
      homeDir: this.homeDir,
      platform: this.platform,
    });
    this.schema = createAppConfigSchema(this.homeDir, this.platform);
  }

  getPath(): string {
    return this.configPath;
  }

  async load(): Promise<AppConfig> {
    let raw: string;
    try {
      raw = await readFile(this.configPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return createDefaultConfig(this.homeDir, this.platform);
      }
      throw error;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      const validated = this.schema.safeParse(parsed);
      if (validated.success) {
        return validated.data;
      }
    } catch {
      // Corrupt JSON falls through to backup and recovery below.
    }

    await this.backupCorruptConfig();
    return createDefaultConfig(this.homeDir, this.platform);
  }

  async save(partial: ConfigPatch | DeepPartial<AppConfig>): Promise<AppConfig> {
    const run = async (): Promise<AppConfig> => {
      const current = await this.load();
      const merged = mergeConfig(current, partial);
      const validated = this.schema.parse(merged);

      const dir = path.dirname(this.configPath);
      await mkdir(dir, { recursive: true, mode: 0o700 });

      const tempPath = `${this.configPath}.${process.pid}.${randomUUID()}.tmp`;
      const serialized = `${JSON.stringify(validated, null, 2)}\n`;

      try {
        await writeFile(tempPath, serialized, {
          encoding: "utf8",
          mode: 0o600,
        });
        if (this.platform !== "win32") {
          await chmod(tempPath, 0o600);
        }
        await rename(tempPath, this.configPath);
      } catch (error) {
        await rm(tempPath, { force: true }).catch(() => undefined);
        throw error;
      }

      return validated;
    };

    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => undefined);
    return next;
  }

  private async backupCorruptConfig(): Promise<void> {
    const backupPath = `${this.configPath}.corrupt`;
    try {
      await rename(this.configPath, backupPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
}
