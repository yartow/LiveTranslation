// Validates the body of POST /api/sermon/analyse: the page's rows, the recording's active intervals and the
// "Today's service" fields. Everything is re-typed field by field and length-capped, like parseSermonItems.

import type { AnalysisInput, AnalysisRow, ActiveInterval } from './sermon-analysis';
import { BIBLE_BOOK_NAMES, type PassageRef } from '../../shared/bible-book-names';

const MAX_ROWS = 5000;
const MAX_TEXT = 100_000;
const MAX_INTERVALS = 2000;

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const time = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 4e12 ? v : undefined);

export interface ParsedAnalysisRequest {
  analysis: AnalysisInput;
  serviceDate: string;
  title: string;
  passages: string;
}

/** The local date (YYYY-MM-DD) the client sent, else today by the server's clock. */
function serviceDateOf(v: unknown): string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date().toISOString().slice(0, 10);
}

export function parseAnalysisRequest(body: unknown): ParsedAnalysisRequest | null {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (!Array.isArray(b.rows) || b.rows.length === 0 || b.rows.length > MAX_ROWS) return null;
  const rows: AnalysisRow[] = [];
  for (const raw of b.rows) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const i = typeof r.i === 'number' && Number.isInteger(r.i) && r.i >= 0 ? r.i : rows.length;
    rows.push({ i, nl: str(r.nl, MAX_TEXT), en: str(r.en, MAX_TEXT), t0: time(r.t0), t1: time(r.t1), ...(r.lyrics === true ? { lyrics: true } : {}) });
  }
  const activity: ActiveInterval[] = [];
  if (Array.isArray(b.activity)) {
    for (const raw of b.activity.slice(0, MAX_INTERVALS)) {
      const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const from = time(a.from);
      const to = time(a.to);
      if (from !== undefined && to !== undefined && to > from) activity.push({ from, to });
    }
  }
  // The passages typed into Today's service, resolved by the page (it reads the Dutch book names).
  const plannedPassages: PassageRef[] = [];
  if (Array.isArray(b.plannedPassages)) {
    for (const raw of b.plannedPassages.slice(0, 20)) {
      const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const bookNumber = p.bookNumber, chapter = p.chapter;
      if (typeof bookNumber !== 'number' || !Number.isInteger(bookNumber) || bookNumber < 1 || bookNumber > BIBLE_BOOK_NAMES.length) continue;
      if (typeof chapter !== 'number' || !Number.isInteger(chapter) || chapter < 1 || chapter > 150) continue;
      const verse = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 176 ? v : null);
      const verseStart = verse(p.verseStart);
      const verseEnd = verseStart !== null ? verse(p.verseEnd) : null;
      plannedPassages.push({ bookNumber, chapter, verseStart, verseEnd: verseEnd !== null && verseEnd >= verseStart! ? verseEnd : null });
    }
  }
  const recording = typeof b.recordingSeconds === 'number' && Number.isFinite(b.recordingSeconds) && b.recordingSeconds >= 0 ? b.recordingSeconds : null;
  const ctx = (b.serviceContext && typeof b.serviceContext === 'object' ? b.serviceContext : {}) as Record<string, unknown>;
  return {
    analysis: { rows, activity, recordingSeconds: recording, typedPreacher: str(ctx.preacher, 120), plannedPassages },
    serviceDate: serviceDateOf(b.serviceDate),
    title: str(ctx.title, 200),
    passages: str(ctx.passages, 600),
  };
}
