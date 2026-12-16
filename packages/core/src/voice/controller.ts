import type {
  AutoListenDecision,
  AutoListenFinalizeInput,
  VoiceSelectionDecision,
  VoiceSelectionInput,
} from "./types.js";

/**
 * Decides whether completing a screen-region selection enters voice auto-listen
 * or proceeds immediately with visual triage.
 */
export function resolveSelectionVoiceAction(
  input: VoiceSelectionInput,
): VoiceSelectionDecision {
  if (input.autoListenAfterSelection && input.sttConfigured) {
    return "auto_listen";
  }
  return "triage";
}

/**
 * Resolves a completed or cancelled auto-listen session to either a voice
 * prompt submission or a clean fallback to visual triage.
 */
export function finalizeAutoListen(
  input: AutoListenFinalizeInput,
): AutoListenDecision {
  if (input.cancelled) {
    return { action: "fallback_triage" };
  }

  const text = input.transcript.trim();
  if (text.length === 0) {
    return { action: "fallback_triage" };
  }

  return { action: "submit_voice", text };
}
