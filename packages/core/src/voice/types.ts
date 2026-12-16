/** Options passed to {@link SttProvider.transcribe}. */
export interface SttTranscribeOptions {
  mimeType: string;
  language?: string;
  signal?: AbortSignal;
}

/** Result returned by a Speech-to-Text provider transcription call. */
export interface SttTranscriptionResult {
  text: string;
}

/** Extensible Speech-to-Text provider contract. */
export interface SttProvider {
  readonly id: string;
  transcribe(
    audio: Uint8Array,
    opts: SttTranscribeOptions,
  ): Promise<SttTranscriptionResult>;
}

/** Machine-readable failure categories for Speech-to-Text transcription. */
export type SttErrorCode = "unconfigured" | "network" | "http_error";

/** Optional metadata attached to an {@link SttError}. */
export interface SttErrorOptions extends ErrorOptions {
  status?: number;
}

/** Typed error thrown by {@link SttProvider} implementations. */
export class SttError extends Error {
  readonly code: SttErrorCode;
  readonly status?: number;

  constructor(code: SttErrorCode, message?: string, options?: SttErrorOptions) {
    super(message ?? `STT error (${code})`, options);
    this.name = "SttError";
    this.code = code;
    if (options?.status !== undefined) {
      this.status = options.status;
    }
  }
}

/** Configuration for {@link OpenAiCompatibleSttProvider}. */
export interface OpenAiCompatibleSttProviderOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  fetchImpl?: typeof fetch;
}

/** Action chosen immediately after screen-region selection completes. */
export type VoiceSelectionDecision = "auto_listen" | "triage";

/** Inputs governing whether post-selection flow enters auto-listen or triage. */
export interface VoiceSelectionInput {
  autoListenAfterSelection: boolean;
  sttConfigured: boolean;
}

/** Inputs governing how a completed or cancelled auto-listen session resolves. */
export interface AutoListenFinalizeInput {
  cancelled: boolean;
  transcript: string;
}

/** Result of finalizing an auto-listen recording session. */
export type AutoListenDecision =
  | { action: "submit_voice"; text: string }
  | { action: "fallback_triage" };
