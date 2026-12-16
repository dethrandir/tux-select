import { describe, expect, it } from "vitest";
import {
  createTranslator,
  getAvailableLocales,
  registerLocale,
  resolveAppLanguage,
} from "../index.js";

describe("i18n", () => {
  it("resolves auto language from LC_ALL/LANG (tr_TR.UTF-8 -> tr, de_DE.UTF-8 -> en fallback)", () => {
    expect(resolveAppLanguage("auto", "tr_TR.UTF-8")).toBe("tr");
    expect(resolveAppLanguage("auto", "en_US.UTF-8")).toBe("en");
    expect(resolveAppLanguage("auto", "de_DE.UTF-8")).toBe("en");
    expect(resolveAppLanguage("auto", "C.UTF-8")).toBe("en");
    expect(resolveAppLanguage("auto", "")).toBe("en");
  });

  it("explicit configured language overrides OS locale", () => {
    expect(resolveAppLanguage("tr", "en_US.UTF-8")).toBe("tr");
    expect(resolveAppLanguage("en", "tr_TR.UTF-8")).toBe("en");
  });

  it("interpolates template variables (e.g., tool name) in en and tr", () => {
    const tEn = createTranslator("en");
    const tTr = createTranslator("tr");

    expect(tEn("activity.tool", { tool: "bash" })).toContain("bash");
    expect(tEn("activity.tool", { tool: "bash" })).not.toContain("{{tool}}");

    expect(tTr("activity.tool", { tool: "bash" })).toContain("bash");
    expect(tTr("activity.tool", { tool: "bash" })).not.toContain("{{tool}}");

    expect(tEn("tray.selectAsk")).toBeTruthy();
    expect(tTr("tray.selectAsk")).toBeTruthy();
    expect(tTr("tray.selectAsk")).not.toBe(tEn("tray.selectAsk"));
  });

  it("supports registering a new community locale at runtime with en fallback for missing keys", () => {
    registerLocale("es", {
      "tray.selectAsk": "Seleccionar y preguntar",
      "activity.tool": "Ejecutando {{tool}}…",
    });

    expect(getAvailableLocales()).toContain("en");
    expect(getAvailableLocales()).toContain("tr");
    expect(getAvailableLocales()).toContain("es");
    expect(resolveAppLanguage("auto", "es_ES.UTF-8")).toBe("es");

    const tEs = createTranslator("es");
    expect(tEs("tray.selectAsk")).toBe("Seleccionar y preguntar");
    expect(tEs("activity.tool", { tool: "grep" })).toBe("Ejecutando grep…");
    expect(tEs("tray.quit")).toBe(createTranslator("en")("tray.quit"));
  });
});
