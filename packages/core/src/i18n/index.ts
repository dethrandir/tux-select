import { en } from "./locales/en.js";
import { tr } from "./locales/tr.js";

export type TranslationKey = keyof typeof en;
export type LocaleCode = "en" | "tr" | (string & {});

const localeRegistry = new Map<
  string,
  Partial<Record<TranslationKey, string>>
>([
  ["en", en],
  ["tr", tr],
]);

function normalizeLocaleTag(raw: string): string {
  const stripped = raw.trim().split(/[.@]/)[0] ?? "";
  return stripped.replace(/_/g, "-").toLowerCase();
}

function lookupRegisteredLocale(tag: string): string | null {
  const normalized = normalizeLocaleTag(tag);
  if (
    !normalized ||
    normalized === "c" ||
    normalized === "posix" ||
    normalized === "auto"
  ) {
    return null;
  }

  if (localeRegistry.has(normalized)) {
    return normalized;
  }

  const base = normalized.split("-")[0];
  if (base && localeRegistry.has(base)) {
    return base;
  }

  return null;
}

function readRuntimeLocale(): string | undefined {
  if (typeof process !== "undefined" && process.env) {
    const envLocale =
      process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
    if (envLocale) {
      return envLocale;
    }
  }

  if (typeof navigator !== "undefined" && navigator.language) {
    return navigator.language;
  }

  return undefined;
}

function interpolate(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(
    /\{\{(\w+)\}\}|\{(\w+)\}/g,
    (match, doubleKey?: string, singleKey?: string) => {
      const key = doubleKey ?? singleKey;
      return key && Object.prototype.hasOwnProperty.call(vars, key)
        ? (vars[key] ?? match)
        : match;
    },
  );
}

export function registerLocale(
  code: string,
  dict: Partial<Record<TranslationKey, string>>,
): void {
  const normalized = normalizeLocaleTag(code);
  if (!normalized) {
    throw new Error("Locale code must not be empty");
  }
  const existing = localeRegistry.get(normalized);
  localeRegistry.set(normalized, existing ? { ...existing, ...dict } : { ...dict });
}

export function getAvailableLocales(): string[] {
  return Array.from(localeRegistry.keys());
}

export function resolveAppLanguage(
  configuredLang: string,
  envLocale?: string,
): string {
  const trimmed = configuredLang.trim();
  if (trimmed && trimmed.toLowerCase() !== "auto") {
    return lookupRegisteredLocale(trimmed) ?? "en";
  }

  const candidate = envLocale !== undefined ? envLocale : readRuntimeLocale();
  return (candidate ? lookupRegisteredLocale(candidate) : null) ?? "en";
}

export function createTranslator(
  locale: string,
): (key: TranslationKey, vars?: Record<string, string>) => string {
  const resolved = lookupRegisteredLocale(locale) ?? "en";
  const dict = localeRegistry.get(resolved) ?? en;

  return (key: TranslationKey, vars?: Record<string, string>): string => {
    const template = dict[key] ?? en[key] ?? key;
    return vars ? interpolate(template, vars) : template;
  };
}

export { en, tr };
