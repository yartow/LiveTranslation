// The raw per-service record kept for analysis later: who preached, how long, how many words, what it cost, and
// the themes / topics / motifs the model found. One SQLite file on this machine (STATS_DB, default
// <DATA_DIR>/stats/services.sqlite), opened with Node's built-in `node:sqlite` — no native package to build.
// Query it with any SQLite tool, e.g.
//   sqlite3 data/stats/services.sqlite "select kind, value, count(*) from service_tags group by 1,2 order by 3 desc"
//
// Rules: opening or writing never throws into a request (a missing/old `node:sqlite` or a read-only disk makes
// `getStatsDb()` return null and the caller carries on without statistics); schema changes go through
// `user_version` migrations; every write is an upsert, so repeating one (a re-run analysis, a repeated usage
// flush) replaces instead of duplicating.

import { createRequire } from 'module';
import { mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { DATA_DIR } from './app-root';
import type { UsageRow } from './usage-meter';
import type { ServicePart } from './service-parts';
import type { CorrectionEffort, Reliability, SettingsUsed, SongSung } from '../../shared/service-record';

// The few parts of node:sqlite's DatabaseSync this file uses (the installed @types/node predates the module).
interface Statement { run(...params: unknown[]): unknown; get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] }
interface Database { exec(sql: string): void; prepare(sql: string): Statement; close(): void }
interface SqliteModule { DatabaseSync: new (file: string) => Database }

const require = createRequire(import.meta.url);

export interface ServiceRecord {
  id: string;
  /** ISO time the page's service was first recorded here. */
  createdAt: string;
  updatedAt: string;
  /** Local date of the service, YYYY-MM-DD. */
  serviceDate: string | null;
  title: string;
  preacher: string;
  /** 'typed' = the operator filled it in, 'guessed' = the model read it from the transcript, '' = unknown. */
  preacherSource: 'typed' | 'guessed' | '';
  passages: string;
  /** Time the microphone was actually recording (pauses and gaps between recordings left out). */
  recordingSeconds: number | null;
  /** Estimated length of the sermon itself, pauses left out. */
  sermonSeconds: number | null;
  /** 'measured' = from the recording's active periods; 'estimated' = wall clock only (e.g. after a reload). */
  sermonTiming: 'measured' | 'estimated' | '';
  sermonWordsNl: number | null;
  sermonWordsEn: number | null;
  sermonRowFirst: number | null;
  sermonRowLast: number | null;
  rowCount: number | null;
  boundaryConfidence: string;
  mainTheme: string;
  summaryText: string;
  analysedAt: string | null;
  analysisProvider: string;
  analysisModel: string;
  /** The operator's one-line remark. */
  note: string;
  /** Marked by the operator (a rehearsal, meeting, test …): left out of the `sermons` view. */
  notSermon: boolean;
  correction: CorrectionEffort | null;
  settings: SettingsUsed | null;
  reliability: Reliability | null;
}

/** One line of the list of records. */
export interface ServiceSummary {
  id: string;
  serviceDate: string | null;
  createdAt: string;
  title: string;
  preacher: string;
  mainTheme: string;
  note: string;
  notSermon: boolean;
  recordingSeconds: number | null;
  costUsd: number;
}

export interface ServiceTag {
  kind: 'theme' | 'topic' | 'motif' | 'bible_book';
  value: string;
  weight: number;
}

/** A Bible passage of one service: where in the Bible, not only which book. */
export interface ServicePassage {
  /** 'planned' = typed into Today's service; 'main' = the text the sermon is about; 'quoted' = another passage it uses. */
  source: 'planned' | 'main' | 'quoted';
  /** 1..66 in canonical order (Genesis = 1). */
  bookNumber: number;
  /** Lowercase English name, e.g. "romans", "1 corinthians". */
  book: string;
  chapter: number;
  /** null = the whole chapter. */
  verseStart: number | null;
  verseEnd: number | null;
  /** "Romans 8:1-11". */
  label: string;
}

export interface ServiceStats {
  service: ServiceRecord | null;
  usage: UsageRow[];
  tags: ServiceTag[];
  passages: ServicePassage[];
  songs: SongSung[];
}

const MIGRATIONS: string[] = [
  `CREATE TABLE services (
     id TEXT PRIMARY KEY,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     service_date TEXT,
     title TEXT NOT NULL DEFAULT '',
     preacher TEXT NOT NULL DEFAULT '',
     preacher_source TEXT NOT NULL DEFAULT '',
     passages TEXT NOT NULL DEFAULT '',
     recording_seconds REAL,
     sermon_seconds REAL,
     sermon_timing TEXT NOT NULL DEFAULT '',
     sermon_words_nl INTEGER,
     sermon_words_en INTEGER,
     sermon_row_first INTEGER,
     sermon_row_last INTEGER,
     row_count INTEGER,
     boundary_confidence TEXT NOT NULL DEFAULT '',
     main_theme TEXT NOT NULL DEFAULT '',
     summary_text TEXT NOT NULL DEFAULT '',
     analysed_at TEXT,
     analysis_provider TEXT NOT NULL DEFAULT '',
     analysis_model TEXT NOT NULL DEFAULT ''
   );
   CREATE TABLE service_usage (
     service_id TEXT NOT NULL,
     provider TEXT NOT NULL,
     model TEXT NOT NULL,
     feature TEXT NOT NULL,
     calls INTEGER NOT NULL DEFAULT 0,
     input_tokens INTEGER NOT NULL DEFAULT 0,
     output_tokens INTEGER NOT NULL DEFAULT 0,
     cached_input_tokens INTEGER NOT NULL DEFAULT 0,
     cache_write_tokens INTEGER NOT NULL DEFAULT 0,
     audio_input_tokens INTEGER NOT NULL DEFAULT 0,
     audio_seconds REAL NOT NULL DEFAULT 0,
     cost_usd REAL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (service_id, provider, model, feature)
   );
   CREATE TABLE service_tags (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     service_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     value TEXT NOT NULL,
     weight REAL NOT NULL DEFAULT 1
   );
   CREATE INDEX service_tags_by_value ON service_tags (kind, value);
   CREATE INDEX service_tags_by_service ON service_tags (service_id);`,
  // 2: the Bible passages of a service with book AND chapter (and verses), not just the book names in service_tags.
  `CREATE TABLE service_passages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     service_id TEXT NOT NULL,
     source TEXT NOT NULL,
     book_number INTEGER NOT NULL,
     book TEXT NOT NULL,
     chapter INTEGER NOT NULL,
     verse_start INTEGER,
     verse_end INTEGER,
     label TEXT NOT NULL
   );
   CREATE INDEX service_passages_by_service ON service_passages (service_id);
   CREATE INDEX service_passages_by_place ON service_passages (book_number, chapter);`,
  // 3: what is measured on Stop, songs sung, the operator's note, and which records the operator deleted
  // (so the cost meter or a page still open cannot write them back).
  `ALTER TABLE services ADD COLUMN note TEXT NOT NULL DEFAULT '';
   ALTER TABLE services ADD COLUMN correction_json TEXT NOT NULL DEFAULT '';
   ALTER TABLE services ADD COLUMN settings_json TEXT NOT NULL DEFAULT '';
   ALTER TABLE services ADD COLUMN reliability_json TEXT NOT NULL DEFAULT '';
   CREATE TABLE service_songs (
     service_id TEXT NOT NULL,
     song_id TEXT NOT NULL,
     title TEXT NOT NULL,
     PRIMARY KEY (service_id, song_id)
   );
   CREATE TABLE deleted_services (id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL);`,
  // 4: per page load, see service-parts.ts.
  `ALTER TABLE services ADD COLUMN parts_json TEXT NOT NULL DEFAULT '';`,
  // 5: sessions that are not a sermon. Query `sermons` instead of `services` for statistics.
  `ALTER TABLE services ADD COLUMN not_sermon INTEGER NOT NULL DEFAULT 0;
   CREATE VIEW sermons AS SELECT * FROM services WHERE not_sermon = 0;`,
];

const parsed = <T>(v: unknown): T | null => {
  try { return v ? JSON.parse(String(v)) as T : null; } catch { return null; }
};

const nowIso = (): string => new Date().toISOString();

export class StatsDb {
  constructor(private readonly db: Database) {
    const current = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    for (let v = current; v < MIGRATIONS.length; v++) {
      db.exec('BEGIN');
      try {
        db.exec(MIGRATIONS[v]);
        db.exec(`PRAGMA user_version = ${v + 1}`);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  private depth = 0;

  /** Runs `fn` in one transaction; inside another transaction it just runs (the outer one commits or rolls back). */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec('BEGIN');
    this.depth = 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth = 0;
    }
  }

  /** Creates the service row when missing (usage can arrive before anything else is known). */
  ensureService(id: string, serviceDate?: string): void {
    if (this.isDeleted(id)) return;
    const now = nowIso();
    this.db.prepare(
      `INSERT INTO services (id, created_at, updated_at, service_date) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(id, now, now, serviceDate ?? now.slice(0, 10));
  }

  /** Writes only the fields given; everything else keeps its value. */
  updateService(id: string, patch: Partial<Omit<ServiceRecord, 'id' | 'createdAt' | 'updatedAt'>>): void {
    this.ensureService(id);
    const columns: Record<string, string> = {
      serviceDate: 'service_date', title: 'title', preacher: 'preacher', preacherSource: 'preacher_source', passages: 'passages',
      recordingSeconds: 'recording_seconds', sermonSeconds: 'sermon_seconds', sermonTiming: 'sermon_timing',
      sermonWordsNl: 'sermon_words_nl', sermonWordsEn: 'sermon_words_en', sermonRowFirst: 'sermon_row_first',
      sermonRowLast: 'sermon_row_last', rowCount: 'row_count', boundaryConfidence: 'boundary_confidence',
      mainTheme: 'main_theme', summaryText: 'summary_text', analysedAt: 'analysed_at',
      analysisProvider: 'analysis_provider', analysisModel: 'analysis_model', note: 'note', notSermon: 'not_sermon',
      correction: 'correction_json', settings: 'settings_json', reliability: 'reliability_json',
    };
    const sets: string[] = ['updated_at = ?'];
    const values: Array<string | number | null> = [nowIso()];
    for (const [key, column] of Object.entries(columns)) {
      const value = (patch as Record<string, unknown>)[key];
      if (value === undefined) continue;
      sets.push(`${column} = ?`);
      // node:sqlite does not bind booleans.
      values.push(column.endsWith('_json') ? JSON.stringify(value) : typeof value === 'boolean' ? Number(value) : value as string | number | null);
    }
    this.db.prepare(`UPDATE services SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }

  /** Replaces every tag of the service (a re-run analysis must not add to the previous one). */
  replaceTags(serviceId: string, tags: ServiceTag[]): void {
    if (this.isDeleted(serviceId)) return;
    this.transaction(() => {
      this.db.prepare('DELETE FROM service_tags WHERE service_id = ?').run(serviceId);
      const insert = this.db.prepare('INSERT INTO service_tags (service_id, kind, value, weight) VALUES (?, ?, ?, ?)');
      for (const t of tags) insert.run(serviceId, t.kind, t.value, t.weight);
    });
  }

  /** Replaces every passage of the service (a re-run analysis must not add to the previous one). */
  replacePassages(serviceId: string, passages: ServicePassage[]): void {
    if (this.isDeleted(serviceId)) return;
    this.transaction(() => {
      this.db.prepare('DELETE FROM service_passages WHERE service_id = ?').run(serviceId);
      const insert = this.db.prepare('INSERT INTO service_passages (service_id, source, book_number, book, chapter, verse_start, verse_end, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const p of passages) insert.run(serviceId, p.source, p.bookNumber, p.book, p.chapter, p.verseStart, p.verseEnd, p.label);
    });
  }

  getPassages(serviceId: string): ServicePassage[] {
    return (this.db.prepare("SELECT source, book_number, book, chapter, verse_start, verse_end, label FROM service_passages WHERE service_id = ? ORDER BY CASE source WHEN 'main' THEN 0 WHEN 'quoted' THEN 1 ELSE 2 END, id").all(serviceId) as Array<Record<string, unknown>>)
      .map(r => ({
        source: r.source as ServicePassage['source'], bookNumber: Number(r.book_number), book: String(r.book), chapter: Number(r.chapter),
        verseStart: r.verse_start === null ? null : Number(r.verse_start), verseEnd: r.verse_end === null ? null : Number(r.verse_end), label: String(r.label),
      }));
  }

  /** Stores absolute usage totals (cumulative since the server started): repeating a flush changes nothing. */
  saveUsage(serviceId: string, rows: UsageRow[]): void {
    if (rows.length === 0 || this.isDeleted(serviceId)) return;
    this.ensureService(serviceId);
    const now = nowIso();
    const upsert = this.db.prepare(
      `INSERT INTO service_usage (service_id, provider, model, feature, calls, input_tokens, output_tokens,
         cached_input_tokens, cache_write_tokens, audio_input_tokens, audio_seconds, cost_usd, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(service_id, provider, model, feature) DO UPDATE SET
         calls = MAX(calls, excluded.calls), input_tokens = MAX(input_tokens, excluded.input_tokens),
         output_tokens = MAX(output_tokens, excluded.output_tokens), cached_input_tokens = MAX(cached_input_tokens, excluded.cached_input_tokens),
         cache_write_tokens = MAX(cache_write_tokens, excluded.cache_write_tokens), audio_input_tokens = MAX(audio_input_tokens, excluded.audio_input_tokens),
         audio_seconds = MAX(audio_seconds, excluded.audio_seconds), cost_usd = excluded.cost_usd, updated_at = excluded.updated_at`,
    );
    this.transaction(() => {
      for (const r of rows) {
        upsert.run(serviceId, r.provider, r.model, r.feature, r.calls, r.inputTokens, r.outputTokens,
          r.cachedInputTokens, r.cacheWriteTokens, r.audioInputTokens, r.audioSeconds, r.costUsd, now);
      }
    });
  }

  getService(id: string): ServiceRecord | null {
    const r = this.db.prepare('SELECT * FROM services WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
      serviceDate: (r.service_date as string | null) ?? null,
      title: String(r.title), preacher: String(r.preacher), preacherSource: r.preacher_source as ServiceRecord['preacherSource'],
      passages: String(r.passages),
      recordingSeconds: (r.recording_seconds as number | null) ?? null, sermonSeconds: (r.sermon_seconds as number | null) ?? null,
      sermonTiming: r.sermon_timing as ServiceRecord['sermonTiming'],
      sermonWordsNl: (r.sermon_words_nl as number | null) ?? null, sermonWordsEn: (r.sermon_words_en as number | null) ?? null,
      sermonRowFirst: (r.sermon_row_first as number | null) ?? null, sermonRowLast: (r.sermon_row_last as number | null) ?? null,
      rowCount: (r.row_count as number | null) ?? null,
      boundaryConfidence: String(r.boundary_confidence), mainTheme: String(r.main_theme), summaryText: String(r.summary_text),
      analysedAt: (r.analysed_at as string | null) ?? null, analysisProvider: String(r.analysis_provider), analysisModel: String(r.analysis_model),
      note: String(r.note), notSermon: Number(r.not_sermon) === 1, correction: parsed<CorrectionEffort>(r.correction_json),
      settings: parsed<SettingsUsed>(r.settings_json), reliability: parsed<Reliability>(r.reliability_json),
    };
  }

  getUsage(serviceId: string): UsageRow[] {
    const rows = this.db.prepare('SELECT * FROM service_usage WHERE service_id = ? ORDER BY provider, model, feature').all(serviceId) as Array<Record<string, unknown>>;
    return rows.map(r => ({
      serviceId, provider: r.provider as UsageRow['provider'], model: String(r.model), feature: String(r.feature),
      calls: Number(r.calls), inputTokens: Number(r.input_tokens), outputTokens: Number(r.output_tokens),
      cachedInputTokens: Number(r.cached_input_tokens), cacheWriteTokens: Number(r.cache_write_tokens),
      audioInputTokens: Number(r.audio_input_tokens), audioSeconds: Number(r.audio_seconds),
      costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
    }));
  }

  getTags(serviceId: string): ServiceTag[] {
    return (this.db.prepare('SELECT kind, value, weight FROM service_tags WHERE service_id = ? ORDER BY kind, weight DESC, value').all(serviceId) as Array<Record<string, unknown>>)
      .map(r => ({ kind: r.kind as ServiceTag['kind'], value: String(r.value), weight: Number(r.weight) }));
  }

  getStats(serviceId: string): ServiceStats {
    return { service: this.getService(serviceId), usage: this.getUsage(serviceId), tags: this.getTags(serviceId), passages: this.getPassages(serviceId), songs: this.getSongs(serviceId) };
  }

  getParts(serviceId: string): Record<string, ServicePart> {
    const r = this.db.prepare('SELECT parts_json FROM services WHERE id = ?').get(serviceId) as { parts_json: string } | undefined;
    return parsed<Record<string, ServicePart>>(r?.parts_json) ?? {};
  }

  setParts(serviceId: string, parts: Record<string, ServicePart>): void {
    this.db.prepare('UPDATE services SET parts_json = ? WHERE id = ?').run(JSON.stringify(parts), serviceId);
  }

  replaceSongs(serviceId: string, songs: SongSung[]): void {
    if (this.isDeleted(serviceId)) return;
    this.transaction(() => {
      this.db.prepare('DELETE FROM service_songs WHERE service_id = ?').run(serviceId);
      const insert = this.db.prepare('INSERT OR IGNORE INTO service_songs (service_id, song_id, title) VALUES (?, ?, ?)');
      for (const s of songs) insert.run(serviceId, s.songId, s.title);
    });
  }

  getSongs(serviceId: string): SongSung[] {
    return (this.db.prepare('SELECT song_id, title FROM service_songs WHERE service_id = ? ORDER BY rowid').all(serviceId) as Array<Record<string, unknown>>)
      .map(r => ({ songId: String(r.song_id), title: String(r.title) }));
  }

  /** Newest first. */
  listServices(): ServiceSummary[] {
    return (this.db.prepare(
      `SELECT s.*, (SELECT COALESCE(SUM(cost_usd), 0) FROM service_usage u WHERE u.service_id = s.id) AS cost
       FROM services s ORDER BY s.service_date DESC, s.created_at DESC`,
    ).all() as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id), serviceDate: (r.service_date as string | null) ?? null, createdAt: String(r.created_at),
      title: String(r.title), preacher: String(r.preacher), mainTheme: String(r.main_theme), note: String(r.note), notSermon: Number(r.not_sermon) === 1,
      recordingSeconds: (r.recording_seconds as number | null) ?? null, costUsd: Number(r.cost),
    }));
  }

  /** Removes everything stored about a service, for good: later writes for this id are ignored. */
  deleteService(id: string): void {
    this.transaction(() => {
      for (const table of ['service_usage', 'service_tags', 'service_passages', 'service_songs']) {
        this.db.prepare(`DELETE FROM ${table} WHERE service_id = ?`).run(id);
      }
      this.db.prepare('DELETE FROM services WHERE id = ?').run(id);
      this.db.prepare('INSERT OR REPLACE INTO deleted_services (id, deleted_at) VALUES (?, ?)').run(id, nowIso());
    });
  }

  isDeleted(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM deleted_services WHERE id = ?').get(id) !== undefined;
  }

  /** The operator asked for this record again ("Analyse service", saving a note). */
  undelete(id: string): void {
    this.db.prepare('DELETE FROM deleted_services WHERE id = ?').run(id);
  }

  close(): void { this.db.close(); }
}

/** Opens (and migrates) a stats database at `file`; ':memory:' for tests. Throws when node:sqlite is unavailable. */
export function openStatsDb(file: string): StatsDb {
  const { DatabaseSync } = require('node:sqlite') as SqliteModule;
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  return new StatsDb(new DatabaseSync(file));
}

export function statsDbPath(): string {
  return process.env.STATS_DB || join(DATA_DIR, 'stats', 'services.sqlite');
}

let shared: StatsDb | null | undefined;

/** The app's database, or null (logged once) when it cannot be opened — statistics then simply do not happen. */
export function getStatsDb(): StatsDb | null {
  if (shared !== undefined) return shared;
  try {
    shared = openStatsDb(statsDbPath());
  } catch (err) {
    console.warn('[stats] The statistics database is not available (needs Node 22.13+ with node:sqlite):', err instanceof Error ? err.message : err);
    shared = null;
  }
  return shared;
}

/** Test hook. */
export function resetStatsDbForTests(): void { shared?.close(); shared = undefined; }
