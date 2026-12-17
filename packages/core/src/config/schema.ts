import os from "node:os";
import { z } from "zod";

export const ThemeModeSchema = z.enum(["system", "dark", "light"]);
export const HandoffTargetSchema = z.enum(["auto", "cli", "desktop"]);

export const OpenCodeModelSchema = z.object({
  providerID: z.string().min(1),
  id: z.string().min(1),
  variant: z.string().min(1).optional(),
});

export const ThemeConfigSchema = z.object({
  mode: ThemeModeSchema.default("system"),
  glassOpacity: z.number().min(0.1).max(1).default(0.88),
});

export const CaptureConfigSchema = z.object({
  freezeOnTrigger: z.boolean().default(true),
  restoreToken: z.string().min(1).optional(),
});

export function createOpenCodeConfigSchema(homeDir?: string) {
  const resolveHome = () => homeDir ?? os.homedir();
  return z.object({
    model: OpenCodeModelSchema.optional(),
    agent: z.string().min(1).optional(),
    workspaceDir: z.string().min(1).default(resolveHome),
    handoffTarget: HandoffTargetSchema.default("auto"),
    terminalCommand: z.string().min(1).optional(),
  });
}

export const OpenCodeConfigSchema = createOpenCodeConfigSchema();

export const VoiceConfigSchema = z.object({
  enabled: z.boolean().default(false),
  autoListenAfterSelection: z.boolean().default(false),
  baseUrl: z.string().default(""),
  model: z.string().min(1).default("whisper-1"),
  language: z.string().min(1).optional(),
});

/** Returns the OS-appropriate default global shortcut (avoids Win+X conflict on Windows). */
export function getDefaultShortcut(
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32" ? "Alt+X" : "Super+X";
}

export function createAppConfigSchema(
  homeDir?: string,
  platform: NodeJS.Platform = process.platform,
) {
  const openCodeSchema = createOpenCodeConfigSchema(homeDir);
  return z.object({
    version: z.literal(2).default(2),
    language: z.string().min(1).default("auto"),
    shortcut: z.string().min(1).default(getDefaultShortcut(platform)),
    autostart: z.boolean().default(true),
    onboardingCompleted: z.boolean().default(false),
    theme: ThemeConfigSchema.default({
      mode: "system",
      glassOpacity: 0.88,
    }),
    capture: CaptureConfigSchema.default({
      freezeOnTrigger: true,
    }),
    opencode: openCodeSchema.default(() => openCodeSchema.parse({})),
    voice: VoiceConfigSchema.default({
      enabled: false,
      autoListenAfterSelection: false,
      baseUrl: "",
      model: "whisper-1",
    }),
  });
}

export const AppConfigSchema = createAppConfigSchema();

export type AppConfig = z.infer<typeof AppConfigSchema>;

export type DeepPartial<T> = {
  [K in keyof T]?: undefined extends T[K]
    ? Exclude<T[K], undefined> | null
    : T[K] extends Record<string, unknown>
      ? DeepPartial<T[K]>
      : T[K];
};

export type ConfigPatch = DeepPartial<AppConfig>;

export function createDefaultConfig(
  homeDir?: string,
  platform: NodeJS.Platform = process.platform,
): AppConfig {
  return createAppConfigSchema(homeDir, platform).parse({});
}

export const DEFAULT_CONFIG: AppConfig = createDefaultConfig();
