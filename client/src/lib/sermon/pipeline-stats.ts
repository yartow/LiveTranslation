// Live health of the transcribe -> translate pipeline, for the "Pipeline" popover in the audio bar:
// how long chunks take to come back, how many are waiting, how translation calls are doing. Pure and
// DOM-free (the clock is a parameter) so the maths is unit-testable. Not an external store: the
// popover polls snapshot(now) once a second, because "how long has the oldest chunk been waiting"
// changes with time alone, with no event to subscribe to.

import type { Reliability } from '../../../../shared/service-record';

export type HealthLevel = 'ok' | 'warn' | 'bad';

export interface PipelineSnapshot {
  /** Commit -> delivered delay of the last chunk / median of the recent ones (ms); null before the first. */
  chunkDelayLastMs: number | null;
  chunkDelayMedianMs: number | null;
  /** Chunks sent and not yet reported done, and how long the oldest has been waiting. */
  backlog: number;
  oldestPendingMs: number;
  reconnects: number;
  translateLastMs: number | null;
  translateMedianMs: number | null;
  /** Translate failures in the last 10 minutes, of which rate-limit (429) ones. */
  translateErrors: number;
  rateLimited: number;
  /** Stretches of speech that could not be transcribed, in the last 10 minutes. */
  speechLost: number;
  level: HealthLevel;
  /** Why the level is not 'ok', in words (empty when ok). */
  reason: string;
}

const SAMPLES = 20;
const WINDOW_MS = 10 * 60_000;
const RECENT_ERRORS_MS = 2 * 60_000;

// Thresholds. A chunk is 4-15 s of speech and Whisper takes 1-2.5 s on the M1 (CLAUDE.md), so a healthy
// delay is a few seconds; many seconds more, or chunks piling up, means the worker or the network is behind.
const WARN_BACKLOG = 3;
const BAD_BACKLOG = 6;
const WARN_DELAY_MS = 12_000;
const BAD_DELAY_MS = 25_000;
const BAD_RECENT_TRANSLATE_ERRORS = 3;

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};

export class PipelineStats {
  private pending = new Map<number, number>(); // chunkIndex -> sent at
  private delays: number[] = [];
  private reconnectCount = 0;
  private translateMs: number[] = [];
  private errors: Array<{ at: number; rateLimited: boolean }> = [];
  private lostAt: number[] = [];
  private speechFailing = false;
  // Whole-page totals for the service record (the fields above only hold the recent past).
  private allDelays: number[] = [];
  private totals = { translations: 0, translationFailures: 0, failedRows: 0, rateLimited: 0, micFailovers: 0 };

  /** A chunk was handed to the server. */
  chunkSent(chunkIndex: number, now: number): void {
    this.pending.set(chunkIndex, now);
  }

  /** The server says every chunk below `done` has been handled (text delivered, or nothing to deliver). */
  chunkProgress(done: number, now: number): void {
    this.pending.forEach((sentAt, index) => {
      if (index >= done) return;
      this.delays.push(Math.max(0, now - sentAt));
      if (this.delays.length > SAMPLES) this.delays.shift();
      if (this.allDelays.length < 20_000) this.allDelays.push(Math.max(0, now - sentAt));
      this.pending.delete(index);
    });
  }

  reconnecting(): void { this.reconnectCount++; }

  /** A chunk could not be transcribed: that stretch of speech is gone. */
  speechLost(now: number): void {
    this.lostAt.push(now);
    this.speechFailing = true;
  }

  /** Text came back for a chunk. */
  speechHeard(): void { this.speechFailing = false; }

  translateOk(ms: number): void {
    this.totals.translations++;
    this.translateMs.push(ms);
    if (this.translateMs.length > SAMPLES) this.translateMs.shift();
  }

  /** One row of a call that otherwise worked (the call itself is counted by translateOk). */
  rowError(rateLimited: boolean, now: number): void {
    this.totals.failedRows++;
    this.recentError(rateLimited, now);
  }

  /** A whole call failed. */
  translateError(rateLimited: boolean, now: number): void {
    this.totals.translations++;
    this.totals.translationFailures++;
    this.recentError(rateLimited, now);
  }

  private recentError(rateLimited: boolean, now: number): void {
    if (rateLimited) this.totals.rateLimited++;
    this.errors.push({ at: now, rateLimited });
  }

  /** The microphone failed or changed under the recording and another one took over. */
  micFailover(): void { this.totals.micFailovers++; }

  serviceTotals(): Reliability {
    return {
      chunks: this.allDelays.length,
      typicalDelayMs: median(this.allDelays),
      worstDelayMs: this.allDelays.length ? this.allDelays.reduce((a, b) => Math.max(a, b), 0) : null,
      reconnects: this.reconnectCount,
      ...this.totals,
    };
  }

  /** A new recording: nothing from the last one is still pending. */
  resetPending(): void { this.pending.clear(); this.speechFailing = false; }

  snapshot(now: number): PipelineSnapshot {
    this.errors = this.errors.filter(e => now - e.at <= WINDOW_MS);
    const backlog = this.pending.size;
    let oldestPendingMs = 0;
    this.pending.forEach(sentAt => { oldestPendingMs = Math.max(oldestPendingMs, now - sentAt); });
    const lastDelay = this.delays.length ? this.delays[this.delays.length - 1] : null;
    const recentErrors = this.errors.filter(e => now - e.at <= RECENT_ERRORS_MS).length;

    let level: HealthLevel = 'ok';
    let reason = '';
    const raise = (to: HealthLevel, why: string) => {
      if (to === 'bad' || (to === 'warn' && level === 'ok')) { level = to; reason = why; }
    };
    if (backlog >= WARN_BACKLOG) raise('warn', `${backlog} chunks waiting for the server`);
    if (oldestPendingMs > WARN_DELAY_MS || (lastDelay ?? 0) > WARN_DELAY_MS) raise('warn', 'transcription is running behind');
    if (backlog >= BAD_BACKLOG) raise('bad', `${backlog} chunks waiting for the server`);
    if (oldestPendingMs > BAD_DELAY_MS || (lastDelay ?? 0) > BAD_DELAY_MS) raise('bad', 'transcription is far behind');
    if (recentErrors >= BAD_RECENT_TRANSLATE_ERRORS) raise('bad', `${recentErrors} translation errors in the last 2 minutes`);
    this.lostAt = this.lostAt.filter(at => now - at <= WINDOW_MS);
    const failingNow = this.speechFailing && this.lostAt.length > 0;
    if (failingNow) { level = 'bad'; reason = 'speech is not being transcribed'; }

    return {
      chunkDelayLastMs: lastDelay,
      chunkDelayMedianMs: median(this.delays),
      backlog,
      oldestPendingMs,
      reconnects: this.reconnectCount,
      translateLastMs: this.translateMs.length ? this.translateMs[this.translateMs.length - 1] : null,
      translateMedianMs: median(this.translateMs),
      translateErrors: this.errors.length,
      rateLimited: this.errors.filter(e => e.rateLimited).length,
      speechLost: this.lostAt.length,
      level,
      reason,
    };
  }
}
