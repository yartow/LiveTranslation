// Client side of sermon mode's "Summary" button (SummaryDialog.tsx): the /api/sermon/transcripts and
// /api/sermon/summary calls, and the boundary sentences picked out of a summary.

import type { SummarySize } from '../../../../shared/summary-size';

export interface TranscriptInfo {
  name: string;
  size: number;
  modified: string;
  preview: string;
  summaries: SummarySize[];
}

export interface SavedSummary {
  file: string;
  summary: string;
}

export interface SummaryModelSettings {
  /** The page's session id, so the server can book the call on this service. */
  serviceId?: string;
  translationProvider: 'openai' | 'claude' | 'ollama';
  model?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
  return body as T;
}

export async function fetchTranscripts(): Promise<TranscriptInfo[]> {
  return (await json<{ transcripts: TranscriptInfo[] }>(await fetch('/api/sermon/transcripts', { cache: 'no-store' }))).transcripts;
}

export async function fetchSummary(file: string, size: SummarySize): Promise<SavedSummary> {
  return json<SavedSummary>(await fetch(`/api/sermon/summary?file=${encodeURIComponent(file)}&size=${size}`, { cache: 'no-store' }));
}

export async function requestSummary(
  files: string[], size: SummarySize, overwrite: boolean, settings: SummaryModelSettings, signal: AbortSignal,
): Promise<SavedSummary> {
  return json<SavedSummary>(await fetch('/api/sermon/summary', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files, size, overwrite, ...settings }),
    signal,
  }));
}

export interface SermonBoundaries {
  start: string;
  end: string;
  confidence: string;
}

/** The "Sermon boundaries" lines at the foot of a summary; '' for one the model left out. */
export function summaryBoundaries(markdown: string): SermonBoundaries {
  const at = markdown.lastIndexOf('Sermon boundaries');
  const tail = at >= 0 ? markdown.slice(at) : '';
  const line = (label: string) => {
    const found = new RegExp(`^[-*]\\s*\\**${label}\\**:\\**[ \\t]*(.*)$`, 'mi').exec(tail);
    return found ? found[1].trim() : '';
  };
  return { start: line('Start'), end: line('End'), confidence: line('Confidence') };
}
