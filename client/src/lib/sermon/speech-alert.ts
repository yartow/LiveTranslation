// Speech that could not be transcribed is gone for good, so the warning for it stays until the operator has seen
// it (SpeechAlertBanner.tsx), also after transcription works again.

export interface SpeechAlert {
  /** The latest answer was a failure: speech is being lost now. */
  failing: boolean;
  /** Stretches of speech lost since the warning appeared. */
  lost: number;
  /** Why the latest one failed, as the server put it. */
  reason: string;
  /** When the first one was lost (ms). */
  since: number;
}

export function speechLost(prev: SpeechAlert | null, reason: string, now: number): SpeechAlert {
  return { failing: true, reason, lost: (prev?.lost ?? 0) + 1, since: prev?.since ?? now };
}

/** Text came back. Returns `prev` itself when there is nothing to change (it arrives with every chunk). */
export function speechHeard(prev: SpeechAlert | null): SpeechAlert | null {
  return prev?.failing ? { ...prev, failing: false } : prev;
}
