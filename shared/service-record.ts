// The measured part of one service's record, sent by the sermon page when recording stops and stored in the
// statistics database (server/lib/stats-db.ts). No model call is involved, and no sermon text.

export interface CorrectionEffort {
  /** Rows the recognizer wrote, and how many of those you changed. */
  nlRows: number;
  nlEdited: number;
  /** Rows the translator wrote, and how many of those you changed. */
  enRows: number;
  enEdited: number;
}

export interface SettingsUsed {
  speechEngine: string;
  speechCorrection: string;
  translator: string;
  glossary: string;
  microphone: string;
  gain: number;
  blockSeconds: number;
  /** The server's git commit, added by the server. */
  appVersion?: string;
}

export interface Reliability {
  chunks: number;
  typicalDelayMs: number | null;
  worstDelayMs: number | null;
  translations: number;
  translationFailures: number;
  rateLimited: number;
  reconnects: number;
  micFailovers: number;
}

export interface SongSung {
  songId: string;
  title: string;
}
