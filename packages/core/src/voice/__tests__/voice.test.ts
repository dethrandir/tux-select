import { describe, expect, it, vi } from "vitest";
import {
  OpenAiCompatibleSttProvider,
  SttError,
  finalizeAutoListen,
  resolveSelectionVoiceAction,
} from "../../index.js";

describe("OpenAiCompatibleSttProvider", () => {
  it("sends multipart/form-data with file, model, language, and Bearer auth to normalized endpoint", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ text: "What does this error mean?" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const provider = OpenAiCompatibleSttProvider({
      baseUrl: "https://api.openai.com/v1///",
      apiKey: "sk-test-123",
      model: "whisper-1",
      fetchImpl: fetchMock,
    });

    expect(provider.id).toBe("openai-compatible");

    const controller = new AbortController();
    const audio = new Uint8Array([1, 2, 3, 4]);
    const result = await provider.transcribe(audio, {
      mimeType: "audio/webm;codecs=opus",
      language: "en",
      signal: controller.signal,
    });

    expect(result).toEqual({ text: "What does this error mean?" });
    expect(capturedUrl).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(capturedInit?.method).toBe("POST");
    expect(capturedInit?.signal).toBe(controller.signal);

    const headers = new Headers(capturedInit?.headers);
    expect(headers.get("authorization")).toBe("Bearer sk-test-123");
    expect(headers.has("content-type")).toBe(false);

    expect(capturedInit?.body).toBeInstanceOf(FormData);
    const form = capturedInit?.body as FormData;
    expect(form.get("model")).toBe("whisper-1");
    expect(form.get("language")).toBe("en");

    const file = form.get("file");
    expect(file).toBeInstanceOf(File);
    const uploaded = file as File;
    expect(uploaded.name).toBe("audio.webm");
    expect(uploaded.type).toBe("audio/webm;codecs=opus");
    expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(audio);
  });

  it("omits Authorization header and language field when apiKey and language are absent", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ text: "Merhaba" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const provider = OpenAiCompatibleSttProvider({
      baseUrl: "http://127.0.0.1:8080",
      apiKey: "   ",
      model: "base",
      fetchImpl: fetchMock,
    });

    const result = await provider.transcribe(new Uint8Array([9, 8]), {
      mimeType: "audio/wav",
    });

    expect(result).toEqual({ text: "Merhaba" });
    expect(capturedUrl).toBe("http://127.0.0.1:8080/audio/transcriptions");

    const headers = new Headers(capturedInit?.headers);
    expect(headers.has("authorization")).toBe(false);

    const form = capturedInit?.body as FormData;
    expect(form.get("model")).toBe("base");
    expect(form.has("language")).toBe(false);
    const uploaded = form.get("file") as File;
    expect(uploaded.name).toBe("audio.wav");
  });

  it("throws typed SttError('unconfigured') when baseUrl is empty or whitespace", async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;
    const provider = OpenAiCompatibleSttProvider({
      baseUrl: "   ",
      model: "whisper-1",
      fetchImpl: fetchMock,
    });

    await expect(
      provider.transcribe(new Uint8Array([1]), { mimeType: "audio/webm" }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof SttError && err.code === "unconfigured",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws typed SttError('network') when fetch rejects", async () => {
    const fetchMock: typeof fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });

    const provider = OpenAiCompatibleSttProvider({
      baseUrl: "http://127.0.0.1:8080",
      model: "whisper-1",
      fetchImpl: fetchMock,
    });

    await expect(
      provider.transcribe(new Uint8Array([1]), { mimeType: "audio/webm" }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof SttError && err.code === "network",
    );
  });

  it("throws typed SttError('http_error') on non-2xx HTTP response", async () => {
    const fetchMock: typeof fetch = vi.fn(async () => {
      return new Response("Invalid API key", { status: 401 });
    });

    const provider = OpenAiCompatibleSttProvider({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "bad-key",
      model: "whisper-1",
      fetchImpl: fetchMock,
    });

    await expect(
      provider.transcribe(new Uint8Array([1]), { mimeType: "audio/webm" }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SttError && err.code === "http_error" && err.status === 401,
    );
  });

  it("throws typed SttError('http_error') when 2xx payload lacks string text", async () => {
    const fetchMock: typeof fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const provider = OpenAiCompatibleSttProvider({
      baseUrl: "https://api.openai.com/v1",
      model: "whisper-1",
      fetchImpl: fetchMock,
    });

    await expect(
      provider.transcribe(new Uint8Array([1]), { mimeType: "audio/webm" }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof SttError && err.code === "http_error",
    );
  });
});

describe("resolveSelectionVoiceAction", () => {
  it("returns 'auto_listen' only when autoListenAfterSelection and sttConfigured are both true", () => {
    expect(
      resolveSelectionVoiceAction({
        autoListenAfterSelection: true,
        sttConfigured: true,
      }),
    ).toBe("auto_listen");
  });

  it("returns 'triage' when sttConfigured is false even if autoListenAfterSelection is true", () => {
    expect(
      resolveSelectionVoiceAction({
        autoListenAfterSelection: true,
        sttConfigured: false,
      }),
    ).toBe("triage");
  });

  it("returns 'triage' when autoListenAfterSelection is false", () => {
    expect(
      resolveSelectionVoiceAction({
        autoListenAfterSelection: false,
        sttConfigured: true,
      }),
    ).toBe("triage");
    expect(
      resolveSelectionVoiceAction({
        autoListenAfterSelection: false,
        sttConfigured: false,
      }),
    ).toBe("triage");
  });
});

describe("finalizeAutoListen", () => {
  it("submits trimmed voice text when not cancelled and transcript is non-empty", () => {
    expect(
      finalizeAutoListen({
        cancelled: false,
        transcript: "  Fix the TypeScript error in bridge.ts  ",
      }),
    ).toEqual({
      action: "submit_voice",
      text: "Fix the TypeScript error in bridge.ts",
    });
  });

  it("falls back to triage when recording is cancelled", () => {
    expect(
      finalizeAutoListen({
        cancelled: true,
        transcript: "Some partial speech",
      }),
    ).toEqual({ action: "fallback_triage" });
  });

  it("falls back to triage on empty or whitespace-only transcript (pure silence)", () => {
    expect(
      finalizeAutoListen({
        cancelled: false,
        transcript: "",
      }),
    ).toEqual({ action: "fallback_triage" });

    expect(
      finalizeAutoListen({
        cancelled: false,
        transcript: "  \n\t  ",
      }),
    ).toEqual({ action: "fallback_triage" });
  });
});
