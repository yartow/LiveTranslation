// Validates the body of POST /api/sermon/service-record, field by field and length-capped.

import type { CorrectionEffort, Reliability, SettingsUsed, SongSung } from '../../shared/service-record';

export interface ParsedServiceRecord {
  /** One per page load, so a service continued after a reload is added up rather than overwritten. */
  pageId: string;
  serviceDate: string;
  title: string;
  preacher: string;
  passages: string;
  recordingSeconds: number | null;
  rowCount: number;
  correction: CorrectionEffort;
  settings: SettingsUsed;
  reliability: Reliability;
  songs: SongSung[];
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? v as Obj : {});
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, 1e9) : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? num(v) : null);

export function parseServiceRecord(body: unknown): ParsedServiceRecord | null {
  const b = obj(body);
  if (typeof b.serviceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.serviceDate)) return null;
  const c = obj(b.correction), s = obj(b.settings), r = obj(b.reliability);
  return {
    pageId: str(b.pageId, 20).replace(/[^a-z0-9]/gi, '') || 'page',
    serviceDate: b.serviceDate,
    title: str(b.title, 200),
    preacher: str(b.preacher, 120),
    passages: str(b.passages, 600),
    recordingSeconds: numOrNull(b.recordingSeconds),
    rowCount: num(b.rowCount),
    correction: { nlRows: num(c.nlRows), nlEdited: num(c.nlEdited), enRows: num(c.enRows), enEdited: num(c.enEdited) },
    settings: {
      speechEngine: str(s.speechEngine, 40), speechCorrection: str(s.speechCorrection, 80), translator: str(s.translator, 120),
      glossary: str(s.glossary, 120), microphone: str(s.microphone, 120), gain: num(s.gain), blockSeconds: num(s.blockSeconds),
    },
    reliability: {
      chunks: num(r.chunks), typicalDelayMs: numOrNull(r.typicalDelayMs), worstDelayMs: numOrNull(r.worstDelayMs),
      translations: num(r.translations), translationFailures: num(r.translationFailures), rateLimited: num(r.rateLimited), failedRows: num(r.failedRows),
      reconnects: num(r.reconnects), micFailovers: num(r.micFailovers),
    },
    songs: (Array.isArray(b.songs) ? b.songs.slice(0, 50) : [])
      .map(obj).map(x => ({ songId: str(x.songId, 80), title: str(x.title, 200) })).filter(x => x.songId),
  };
}
