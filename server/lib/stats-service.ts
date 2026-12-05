// Glue between the in-memory usage meter and the stats database: periodic flush, and the two requests the page makes
// (the Stats dialog's numbers, "Analyse service"). Kept out of routes.ts so it can be tested without HTTP.

import { getStatsDb, type ServicePassage, type ServiceRecord, type ServiceTag, type StatsDb } from './stats-db';
import { takeDirtyServices, totalsFor, usageFor, UNATTRIBUTED, type UsageRow, type UsageTotals } from './usage-meter';
import { PRICES_AS_OF } from './llm/prices';
import type { AnalysisResult } from './sermon-analysis';
import { tagsFrom } from './sermon-analysis';
import type { SongSung } from '../../shared/service-record';
import type { ParsedServiceRecord } from './service-record-request';
import { appVersion } from './app-version';
import { combineParts } from './service-parts';

/** Writes the usage of every service that changed since the last flush. Never throws. */
export function flushUsage(db: StatsDb | null = getStatsDb()): void {
  const ids = takeDirtyServices();
  if (!db) return;
  for (const id of ids) {
    if (id === UNATTRIBUTED) continue;
    try { db.saveUsage(id, usageFor(id)); } catch (err) { console.warn('[stats] could not save usage:', err instanceof Error ? err.message : err); }
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Flushes once a minute; the timer never keeps the process alive and does nothing while no model call was made. */
export function startUsageFlush(): void {
  if (timer) return;
  timer = setInterval(() => flushUsage(), 60_000);
  timer.unref();
}

export interface ServiceStatsResponse {
  /** False when the database could not be opened: only the usage counted since the server started is shown. */
  stored: boolean;
  service: ServiceRecord | null;
  usage: UsageRow[];
  totals: UsageTotals;
  tags: ServiceTag[];
  /** Bible passages with book and chapter: the typed ones and those the analysis found. */
  passages: ServicePassage[];
  songs: SongSung[];
  pricesAsOf: string;
}

export function statsFor(serviceId: string, db: StatsDb | null = getStatsDb()): ServiceStatsResponse {
  flushUsage(db);
  if (!db) {
    const usage = usageFor(serviceId);
    return { stored: false, service: null, usage, totals: totalsFor(usage), tags: [], passages: [], songs: [], pricesAsOf: PRICES_AS_OF };
  }
  const { service, usage, tags, passages, songs } = db.getStats(serviceId);
  return { stored: true, service, usage, totals: totalsFor(usage), tags, passages, songs, pricesAsOf: PRICES_AS_OF };
}

export interface AnalysisMeta {
  serviceDate: string;
  title: string;
  passages: string;
  recordingSeconds: number | null;
  provider: string;
  model: string;
}

/** Stores one analysis (replacing the previous one of the same service) and returns what the dialog shows. */
export function saveAnalysis(serviceId: string, result: AnalysisResult, meta: AnalysisMeta, db: StatsDb): ServiceStatsResponse {
  // One transaction: a failure in the last step must not leave the new record with the old tags or passages.
  db.transaction(() => {
    db.undelete(serviceId);
    db.updateService(serviceId, {
      serviceDate: meta.serviceDate,
      title: meta.title,
      passages: meta.passages,
      preacher: result.preacher,
      preacherSource: result.preacherSource,
      // The measured total (all page loads) beats what the analysing page saw.
      recordingSeconds: Object.keys(db.getParts(serviceId)).length ? undefined : meta.recordingSeconds,
      sermonSeconds: result.sermonSeconds,
      sermonTiming: result.sermonTiming,
      sermonWordsNl: result.sermonWordsNl,
      sermonWordsEn: result.sermonWordsEn,
      sermonRowFirst: result.sermonRowFirst,
      sermonRowLast: result.sermonRowLast,
      rowCount: result.rowCount,
      boundaryConfidence: result.boundaryConfidence,
      mainTheme: result.analysis.mainTheme,
      summaryText: result.analysis.summary,
      analysedAt: new Date().toISOString(),
      analysisProvider: meta.provider,
      analysisModel: meta.model,
    });
    db.replaceTags(serviceId, tagsFrom(result.analysis));
    db.replacePassages(serviceId, result.passages);
  });
  return statsFor(serviceId, db);
}

/** Stores what the page measured (on Stop). Empty text fields never overwrite what is already there. */
export function saveMeasured(serviceId: string, r: ParsedServiceRecord, db: StatsDb): void {
  if (db.isDeleted(serviceId)) return;
  db.transaction(() => {
    db.ensureService(serviceId, r.serviceDate);
    const parts = { ...db.getParts(serviceId), [r.pageId]: { recordingSeconds: r.recordingSeconds, reliability: r.reliability } };
    db.setParts(serviceId, parts);
    const whole = combineParts(Object.values(parts));
    db.updateService(serviceId, {
      serviceDate: r.serviceDate,
      title: r.title || undefined,
      passages: r.passages || undefined,
      ...(r.preacher ? { preacher: r.preacher, preacherSource: 'typed' as const } : {}),
      recordingSeconds: whole.recordingSeconds ?? undefined,
      rowCount: r.rowCount,
      correction: r.correction,
      settings: { ...r.settings, appVersion: appVersion() },
      reliability: whole.reliability,
    });
    db.replaceSongs(serviceId, r.songs);
  });
}
