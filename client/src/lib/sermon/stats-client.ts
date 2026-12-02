// Client side of the Stats dialog: GET /api/sermon/stats and POST /api/sermon/analyse (server/lib/stats-service.ts),
// and the rows the analysis is made from. Types mirror the server's ServiceStatsResponse.

import type { SegmentStoreState } from './segment-store';
import type { ActiveInterval } from './activity';
import type { ServiceContext } from './service-context';

export interface UsageRowDto {
  provider: 'openai' | 'anthropic' | 'ollama';
  model: string;
  feature: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

export interface ServiceRecordDto {
  id: string;
  title: string;
  preacher: string;
  preacherSource: 'typed' | 'guessed' | '';
  recordingSeconds: number | null;
  sermonSeconds: number | null;
  sermonTiming: 'measured' | 'estimated' | '';
  sermonWordsNl: number | null;
  sermonWordsEn: number | null;
  boundaryConfidence: string;
  mainTheme: string;
  summaryText: string;
  analysedAt: string | null;
}

export interface ServiceStatsDto {
  stored: boolean;
  service: ServiceRecordDto | null;
  usage: UsageRowDto[];
  totals: { openaiUsd: number | null; anthropicUsd: number | null; ollamaCalls: number; openaiTokens: number; anthropicTokens: number; incomplete: boolean };
  tags: Array<{ kind: 'theme' | 'topic' | 'motif' | 'bible_book'; value: string; weight: number }>;
  pricesAsOf: string;
}

export interface AnalysisRowDto { i: number; nl: string; en: string; t0?: number; t1?: number; lyrics?: boolean }

/** The page's rows as the analysis wants them: both languages and when the row was created / last written by speech. */
export function buildAnalysisRows(state: SegmentStoreState): AnalysisRowDto[] {
  return state.ids.map((id, i) => {
    const s = state.byId[id];
    return { i, nl: s.sourceText, en: s.translatedText, t0: s.createdAt, t1: s.asrAt, ...(s.lyrics ? { lyrics: true } : {}) };
  });
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `The server answered ${res.status}`);
  return body as T;
}

export async function fetchStats(sessionId: string, signal?: AbortSignal): Promise<ServiceStatsDto> {
  return json<ServiceStatsDto>(await fetch(`/api/sermon/stats?session=${encodeURIComponent(sessionId)}`, { cache: 'no-store', signal }));
}

export interface AnalysisRequest {
  sessionId: string;
  rows: AnalysisRowDto[];
  activity: ActiveInterval[];
  recordingSeconds: number | null;
  serviceContext: Pick<ServiceContext, 'title' | 'preacher' | 'passages'>;
  /** Local date, YYYY-MM-DD. */
  serviceDate: string;
  translationProvider: 'openai' | 'claude' | 'ollama';
  model?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
}

export async function requestAnalysis(req: AnalysisRequest, signal?: AbortSignal): Promise<ServiceStatsDto> {
  return json<ServiceStatsDto>(await fetch('/api/sermon/analyse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  }));
}

/** "1 h 12 min", "7 min 05 s", "45 s"; '–' when unknown. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')} min`;
  if (m > 0) return `${m} min ${String(s).padStart(2, '0')} s`;
  return `${s} s`;
}

/** "$0.0123"; small amounts keep 4 decimals so a cheap service does not read as $0.00. */
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined) return '–';
  return `$${value < 1 ? value.toFixed(4) : value.toFixed(2)}`;
}
