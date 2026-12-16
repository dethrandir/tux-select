import type { TriageResult } from "./types.js";

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return fenceMatch?.[1]?.trim() ?? trimmed;
}

function extractBalancedJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  return null;
}

function tryParseTriageJson(candidate: string): TriageResult | null {
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.summary !== "string") {
      return null;
    }

    const summary = record.summary.trim();
    if (!summary) {
      return null;
    }

    let suggestion: string | null = null;
    if (typeof record.suggestion === "string") {
      const trimmedSuggestion = record.suggestion.trim();
      suggestion = trimmedSuggestion.length > 0 ? trimmedSuggestion : null;
    }

    return { summary, suggestion };
  } catch {
    return null;
  }
}

function cleanProseFallback(rawText: string): string {
  const withoutFences = rawText.replace(/```[\s\S]*?```/g, (block) =>
    block.replace(/^```(?:json)?\s*/i, "").replace(/```$/g, ""),
  );

  // Strip malformed JSON wrapper keys and brace artifacts if the model emitted broken JSON.
  const withoutJsonArtifacts = withoutFences
    .replace(/"(?:summary|suggestion)"\s*:\s*/gi, "")
    .replace(/[{}]/g, " ")
    .replace(/^["',\s]+|["',\s]+$/g, "");

  const lines = withoutJsonArtifacts
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]+|\d+[.)]|#+)\s*/, "").trim())
    .filter((line) => line.length > 0);

  const normalized = lines.join(" ").replace(/\s+/g, " ").trim();
  if (!normalized) {
    return "";
  }

  const sentences = normalized
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (sentences.length === 0) {
    return normalized;
  }

  return sentences.slice(0, 2).join(" ");
}

/**
 * Parses a triage response from the model, supporting raw JSON, fenced JSON,
 * embedded JSON objects, and clean 1-2 sentence prose fallback without leaking braces.
 */
export function parseTriageResponse(rawText: string): TriageResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { summary: "", suggestion: null };
  }

  const unfenced = stripCodeFences(trimmed);
  const direct = tryParseTriageJson(unfenced);
  if (direct) {
    return direct;
  }

  const embedded = extractBalancedJsonObject(unfenced);
  if (embedded) {
    const parsedEmbedded = tryParseTriageJson(embedded);
    if (parsedEmbedded) {
      return parsedEmbedded;
    }
  }

  return {
    summary: cleanProseFallback(trimmed),
    suggestion: null,
  };
}
