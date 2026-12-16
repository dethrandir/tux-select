import { useCallback, useEffect, useRef, useState } from "react";

export type VoiceRecorderStatus = "idle" | "listening" | "transcribing";

export interface UseVoiceRecorderOptions {
  transcribeAudio: (
    audioBytes: Uint8Array,
    mimeType: string,
  ) => Promise<{ text: string }>;
  onTranscript: (text: string) => void;
  onEmptyTranscript?: () => void;
  onCancel?: () => void;
  onError?: (message: string) => void;
  silenceTimeoutMs?: number;
  noSpeechTimeoutMs?: number;
  speechThreshold?: number;
  silenceThreshold?: number;
}

export interface UseVoiceRecorderResult {
  status: VoiceRecorderStatus;
  level: number;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
}

const PREFERRED_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
];

function pickMimeType(): string {
  if (typeof MediaRecorder === "undefined") {
    return "audio/webm";
  }
  for (const mime of PREFERRED_MIME_TYPES) {
    if (
      typeof MediaRecorder.isTypeSupported === "function" &&
      MediaRecorder.isTypeSupported(mime)
    ) {
      return mime;
    }
  }
  return "audio/webm";
}

/**
 * Captures microphone audio via MediaRecorder and uses Web Audio AnalyserNode
 * RMS energy to auto-stop after sustained silence following speech onset.
 */
export function useVoiceRecorder(
  options: UseVoiceRecorderOptions,
): UseVoiceRecorderResult {
  const {
    transcribeAudio,
    onTranscript,
    onEmptyTranscript,
    onCancel,
    onError,
    silenceTimeoutMs = 1500,
    noSpeechTimeoutMs = 4500,
    speechThreshold = 0.018,
    silenceThreshold = 0.012,
  } = options;

  const [status, setStatus] = useState<VoiceRecorderStatus>("idle");
  const [level, setLevel] = useState(0);

  const statusRef = useRef<VoiceRecorderStatus>("idle");
  const startingRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const noSpeechTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noSpeechTimedOutRef = useRef(false);
  const chunksRef = useRef<Blob[]>([]);
  const cancelledRef = useRef(false);

  const callbacksRef = useRef({
    transcribeAudio,
    onTranscript,
    onEmptyTranscript,
    onCancel,
    onError,
  });
  callbacksRef.current = {
    transcribeAudio,
    onTranscript,
    onEmptyTranscript,
    onCancel,
    onError,
  };

  const setStatusSynced = useCallback((next: VoiceRecorderStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const cleanupMedia = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (noSpeechTimerRef.current !== null) {
      clearTimeout(noSpeechTimerRef.current);
      noSpeechTimerRef.current = null;
    }

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }

    setLevel(0);
  }, []);

  const stop = useCallback(() => {
    if (statusRef.current !== "listening") {
      return;
    }
    const recorder = recorderRef.current;
    cleanupMedia();
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      setStatusSynced("idle");
    }
  }, [cleanupMedia, setStatusSynced]);

  const cancel = useCallback(() => {
    if (statusRef.current !== "listening" && !startingRef.current) {
      return;
    }
    cancelledRef.current = true;
    noSpeechTimedOutRef.current = false;
    const recorder = recorderRef.current;
    cleanupMedia();
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }
    chunksRef.current = [];
    setStatusSynced("idle");
    callbacksRef.current.onCancel?.();
  }, [cleanupMedia, setStatusSynced]);

  const start = useCallback(async () => {
    if (statusRef.current !== "idle" || startingRef.current) {
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      callbacksRef.current.onError?.("Microphone capture is unavailable");
      return;
    }

    startingRef.current = true;
    cancelledRef.current = false;
    noSpeechTimedOutRef.current = false;
    chunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelledRef.current) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }
      streamRef.current = stream;

      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, { mimeType });
      recorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const wasCancelled = cancelledRef.current;
        const wasNoSpeechTimeout = noSpeechTimedOutRef.current;
        noSpeechTimedOutRef.current = false;
        const recordedChunks = chunksRef.current;
        chunksRef.current = [];
        recorderRef.current = null;

        if (wasCancelled) {
          setStatusSynced("idle");
          return;
        }

        if (wasNoSpeechTimeout || recordedChunks.length === 0) {
          setStatusSynced("idle");
          callbacksRef.current.onEmptyTranscript?.();
          return;
        }

        const blob = new Blob(recordedChunks, {
          type: recorder.mimeType || mimeType,
        });

        setStatusSynced("transcribing");
        void blob
          .arrayBuffer()
          .then((buf) =>
            callbacksRef.current.transcribeAudio(
              new Uint8Array(buf),
              blob.type || mimeType,
            ),
          )
          .then((result) => {
            const text = result.text.trim();
            if (text.length > 0) {
              callbacksRef.current.onTranscript(text);
            } else {
              callbacksRef.current.onEmptyTranscript?.();
            }
          })
          .catch((error: unknown) => {
            const msg =
              error instanceof Error ? error.message : String(error);
            callbacksRef.current.onError?.(msg);
          })
          .finally(() => {
            setStatusSynced("idle");
          });
      };

      const triggerNoSpeechTimeout = () => {
        if (statusRef.current !== "listening") {
          return;
        }
        noSpeechTimedOutRef.current = true;
        stop();
      };

      setStatusSynced("listening");
      recorder.start(100);

      if (noSpeechTimeoutMs > 0) {
        noSpeechTimerRef.current = setTimeout(
          triggerNoSpeechTimeout,
          noSpeechTimeoutMs,
        );
      }

      // Set up Web Audio AnalyserNode for RMS silence VAD.
      if (typeof AudioContext !== "undefined") {
        const audioCtx = new AudioContext();
        audioCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);

        const samples = new Float32Array(analyser.fftSize);
        const startedAt = performance.now();
        let hasSpoken = false;
        let silenceStartedAt: number | null = null;

        const sampleLoop = () => {
          if (statusRef.current !== "listening") {
            return;
          }

          analyser.getFloatTimeDomainData(samples);
          let sumSquares = 0;
          for (let i = 0; i < samples.length; i += 1) {
            const s = samples[i] ?? 0;
            sumSquares += s * s;
          }
          const rms = Math.sqrt(sumSquares / samples.length);
          setLevel(Math.min(1, rms * 8));

          const now = performance.now();
          if (rms >= speechThreshold) {
            if (!hasSpoken) {
              hasSpoken = true;
              if (noSpeechTimerRef.current !== null) {
                clearTimeout(noSpeechTimerRef.current);
                noSpeechTimerRef.current = null;
              }
            }
            silenceStartedAt = null;
          } else if (hasSpoken && rms < silenceThreshold) {
            if (silenceStartedAt === null) {
              silenceStartedAt = now;
            } else if (now - silenceStartedAt >= silenceTimeoutMs) {
              stop();
              return;
            }
          } else if (
            !hasSpoken &&
            noSpeechTimeoutMs > 0 &&
            now - startedAt >= noSpeechTimeoutMs
          ) {
            triggerNoSpeechTimeout();
            return;
          }

          rafRef.current = requestAnimationFrame(sampleLoop);
        };

        rafRef.current = requestAnimationFrame(sampleLoop);
      }
    } catch (error: unknown) {
      cleanupMedia();
      setStatusSynced("idle");
      const msg = error instanceof Error ? error.message : String(error);
      callbacksRef.current.onError?.(msg);
    } finally {
      startingRef.current = false;
    }
  }, [
    cleanupMedia,
    noSpeechTimeoutMs,
    setStatusSynced,
    silenceThreshold,
    silenceTimeoutMs,
    speechThreshold,
    stop,
  ]);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      cleanupMedia();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      }
    };
  }, [cleanupMedia]);

  return { status, level, start, stop, cancel };
}
