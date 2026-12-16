export {
  type AppConfig,
  AppConfigSchema,
  CaptureConfigSchema,
  type ConfigPatch,
  createAppConfigSchema,
  createDefaultConfig,
  DEFAULT_CONFIG,
  type DeepPartial,
  HandoffTargetSchema,
  OpenCodeConfigSchema,
  OpenCodeModelSchema,
  ThemeConfigSchema,
  ThemeModeSchema,
  VoiceConfigSchema,
} from "./config/schema.js";
export {
  ConfigStore,
  type ConfigStoreOptions,
  resolveConfigPath,
} from "./config/store.js";
export {
  createTranslator,
  en,
  getAvailableLocales,
  type LocaleCode,
  registerLocale,
  resolveAppLanguage,
  tr,
  type TranslationKey,
} from "./i18n/index.js";
