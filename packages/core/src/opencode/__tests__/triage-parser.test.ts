import { describe, expect, it } from "vitest";
import {
  buildDirectPromptInstruction,
  buildPostTriagePromptInstruction,
  buildTriagePrompt,
} from "../prompts.js";
import { parseTriageResponse } from "../triage-parser.js";

describe("parseTriageResponse", () => {
  it("parses raw JSON summary and suggestion", () => {
    const raw = JSON.stringify({
      summary: "A Vite build error about a missing CSS module import.",
      suggestion: "Want me to locate and fix the import path?",
    });

    expect(parseTriageResponse(raw)).toEqual({
      summary: "A Vite build error about a missing CSS module import.",
      suggestion: "Want me to locate and fix the import path?",
    });
  });

  it("parses JSON wrapped in markdown code fences", () => {
    const raw = [
      "```json",
      "{",
      '  "summary": "A TypeScript compiler error in bridge.ts.",',
      '  "suggestion": "Should I inspect the type mismatch?"',
      "}",
      "```",
    ].join("\n");

    expect(parseTriageResponse(raw)).toEqual({
      summary: "A TypeScript compiler error in bridge.ts.",
      suggestion: "Should I inspect the type mismatch?",
    });
  });

  it("normalizes missing or empty suggestion to null", () => {
    const raw = '{"summary":"Terminal showing git status with two modified files.","suggestion":""}';

    expect(parseTriageResponse(raw)).toEqual({
      summary: "Terminal showing git status with two modified files.",
      suggestion: null,
    });
  });

  it("falls back cleanly to 1-2 sentences when LLM returns multi-line plain prose", () => {
    const raw = [
      "Here is what I see in the screenshot:",
      "",
      "- A Docker Compose log showing PostgreSQL refusing connections on port 5432.",
      "- The app container exited with code 1 right after startup.",
      "- There are also several unrelated environment warnings below.",
    ].join("\n");

    const result = parseTriageResponse(raw);
    expect(result.suggestion).toBeNull();
    expect(result.summary).not.toContain("{");
    expect(result.summary).not.toContain("}");
    expect(result.summary).toBe(
      "Here is what I see in the screenshot: A Docker Compose log showing PostgreSQL refusing connections on port 5432. The app container exited with code 1 right after startup.",
    );
  });

  it("does not leak brace artifacts when JSON is malformed", () => {
    const raw = '{"summary": "Broken JSON output. Need to check logs.", "suggestion":';

    const result = parseTriageResponse(raw);
    expect(result.suggestion).toBeNull();
    expect(result.summary).not.toContain("{");
    expect(result.summary).not.toContain("}");
    expect(result.summary.length).toBeGreaterThan(0);
  });

  it("handles empty input gracefully", () => {
    expect(parseTriageResponse("   \n  ")).toEqual({
      summary: "",
      suggestion: null,
    });
  });
});

describe("prompts", () => {
  it("buildTriagePrompt encodes compact JSON shape, minimal reasoning, and 3-tier language priority", () => {
    const prompt = buildTriagePrompt("tr");
    expect(prompt).toContain('{"summary":"...","suggestion":"..."}');
    expect(prompt).toContain("Turkish");
    expect(prompt).toContain("user > app > system");
    expect(prompt).toContain("minimal reasoning");
  });

  it("buildDirectPromptInstruction encodes user > app > system language rule and conciseness", () => {
    const instruction = buildDirectPromptInstruction("en");
    expect(instruction).toContain("English");
    expect(instruction).toContain("user > app > system");
    expect(instruction).toContain("minimal reasoning");
  });

  it("buildPostTriagePromptInstruction overrides the earlier triage JSON-only format", () => {
    const instruction = buildPostTriagePromptInstruction();
    expect(instruction).toContain("triage step is complete");
    expect(instruction).toContain("Do NOT reply with the triage JSON format");
    expect(instruction).toContain("match the user's message language");
  });
});
