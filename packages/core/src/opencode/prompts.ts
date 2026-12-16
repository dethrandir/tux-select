const LANGUAGE_LABELS: Record<string, string> = {
  en: "English",
  tr: "Turkish",
};

function formatLanguageName(langCode: string): string {
  const normalized = langCode.trim().toLowerCase();
  const base = normalized.split("-")[0] ?? normalized;
  return LANGUAGE_LABELS[normalized] ?? LANGUAGE_LABELS[base] ?? (langCode.trim() || "English");
}

/**
 * Builds the fast screenshot triage prompt with strict compact JSON output
 * and the 3-tier language override rule (`user > app > system`).
 */
export function buildTriagePrompt(defaultLang: string): string {
  const appLanguage = formatLanguageName(defaultLang);
  return [
    "Analyze the attached screen selection directly with minimal reasoning.",
    "Respond ONLY with valid compact JSON (no markdown fences, no extra text) using this exact shape:",
    '{"summary":"...","suggestion":"..."}',
    "Rules:",
    "- summary: at most 2 short, direct sentences describing what is shown; zero filler or preamble.",
    '- suggestion: 1 crisp follow-up question the user might ask next, or null if none.',
    `- Language priority (user > app > system): if the selected content clearly reflects a user language, reply in that language; otherwise reply in ${appLanguage}; otherwise fall back to the system locale.`,
  ].join("\n");
}

/**
 * Builds concise behavioral instructions for direct and follow-up turns,
 * enforcing `user > app > system` language selection and minimal reasoning.
 */
export function buildDirectPromptInstruction(defaultLang: string): string {
  const appLanguage = formatLanguageName(defaultLang);
  return [
    "Response instructions: answer directly and concisely with minimal reasoning and no filler.",
    `Language priority (user > app > system): always match the user's message language first; if unclear or non-linguistic, use ${appLanguage}; otherwise fall back to the system locale.`,
  ].join(" ");
}
