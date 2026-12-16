import {
  type OpenAiCompatibleSttProviderOptions,
  SttError,
  type SttProvider,
  type SttTranscribeOptions,
  type SttTranscriptionResult,
} from "./types.js";

const AUDIO_EXTENSION_BY_MIME: Record<string, string> = {
  "audio/webm": "webm",
  "video/webm": "webm",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/flac": "flac",
};

function resolveAudioFilename(mimeType: string): string {
  const baseMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = AUDIO_EXTENSION_BY_MIME[baseMime] ?? "bin";
  return `audio.${ext}`;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readErrorDetail(response: Response): Promise<string> {
  try {
    return (await response.text()).trim();
  } catch {
    return "";
  }
}

/**
 * Creates an OpenAI-compatible Speech-to-Text provider targeting
 * `POST {baseUrl}/audio/transcriptions` with `multipart/form-data`.
 */
export function OpenAiCompatibleSttProvider(
  opts: OpenAiCompatibleSttProviderOptions,
): SttProvider {
  const fetchImpl = opts.fetchImpl ?? fetch;

  return {
    id: "openai-compatible",

    async transcribe(
      audio: Uint8Array,
      transcribeOpts: SttTranscribeOptions,
    ): Promise<SttTranscriptionResult> {
      const normalizedBaseUrl = normalizeBaseUrl(opts.baseUrl);
      if (!normalizedBaseUrl) {
        throw new SttError("unconfigured", "STT base URL is not configured.");
      }

      const model = opts.model.trim();
      if (!model) {
        throw new SttError("unconfigured", "STT model is not configured.");
      }

      const form = new FormData();
      // Copy into a fresh Uint8Array so BlobPart receives an ArrayBuffer-backed view.
      const blob = new Blob([new Uint8Array(audio)], {
        type: transcribeOpts.mimeType,
      });
      form.append("file", blob, resolveAudioFilename(transcribeOpts.mimeType));
      form.append("model", model);

      const language = transcribeOpts.language?.trim();
      if (language) {
        form.append("language", language);
      }

      const headers: Record<string, string> = {};
      const apiKey = opts.apiKey?.trim();
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      let response: Response;
      try {
        response = await fetchImpl(`${normalizedBaseUrl}/audio/transcriptions`, {
          method: "POST",
          headers,
          body: form,
          signal: transcribeOpts.signal,
        });
      } catch (error) {
        throw new SttError(
          "network",
          `STT request failed: ${getErrorMessage(error)}`,
          { cause: error },
        );
      }

      if (!response.ok) {
        const detail = await readErrorDetail(response);
        const suffix = detail ? `: ${detail.slice(0, 200)}` : "";
        throw new SttError(
          "http_error",
          `STT endpoint returned HTTP ${response.status}${suffix}`,
          { status: response.status },
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error) {
        throw new SttError(
          "http_error",
          `STT endpoint returned invalid JSON: ${getErrorMessage(error)}`,
          { status: response.status, cause: error },
        );
      }

      if (
        !payload ||
        typeof payload !== "object" ||
        typeof (payload as { text?: unknown }).text !== "string"
      ) {
        throw new SttError(
          "http_error",
          "STT endpoint response is missing a string 'text' field.",
          { status: response.status },
        );
      }

      return { text: (payload as { text: string }).text };
    },
  };
}
