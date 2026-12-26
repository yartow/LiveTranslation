// Rows whose translation failed are tried again by themselves, so an outage (service down, out of credit, rate
// limit, wrong key) does not leave holes on the phones. Deliberately not "retry every red row on the next tick":
// while nothing works, one row is tried every so often; once a call succeeds again, the rest follow a few at a time.
// Pure and DOM-free; useTranslationQueue.ts does the calling.

/** Wait after the last failure before trying one row again; doubles up to MAX_PROBE_MS. */
export const FIRST_PROBE_MS = 10_000;
export const MAX_PROBE_MS = 30_000;
/** Tries while nothing works (about half an hour). After that the operator's Refresh is the way. */
export const MAX_PROBES = 60;
export const RETRY_BATCH = 3;
/** A row that fails this often while other calls succeed is broken itself, not the service. */
export const MAX_STRIKES = 3;

/** 'retry': still red and nothing is being done for it; 'busy': being translated now; 'gone': edited, fixed, deleted… */
export type RowView = 'retry' | 'busy' | 'gone';

interface Failed<T> {
  /** hashText of the source that failed: an edit makes the row a new one. */
  hash: string;
  /** What has to be sent again as it was (the Bible reading it was checked against). */
  request: T;
  failedAt: number;
  strikes: number;
}

export interface DueRows<T> {
  /** 'catch-up': the service works again. 'probe': one row, to find out whether it does. */
  kind: 'catch-up' | 'probe';
  rows: Array<{ id: string; request: T }>;
}

export class FailedRows<T> {
  private rows = new Map<string, Failed<T>>();
  private lastSuccessAt = 0;
  private lastFailureAt = 0;
  private probeDelay = FIRST_PROBE_MS;
  private probes = 0;

  failed(id: string, hash: string, request: T, now: number): void {
    const before = this.rows.get(id);
    const same = before?.hash === hash ? before : undefined;
    const strikes = same ? same.strikes + (this.lastSuccessAt > same.failedAt ? 1 : 0) : 0;
    this.rows.set(id, { hash, request, failedAt: now, strikes });
    this.lastFailureAt = now;
  }

  /**
   * A model translation came through, so what failed before is due at once. Not for a row that needed no model
   * (a word-for-word Bible verse): that says nothing about the provider.
   */
  serviceWorks(now: number): void {
    this.lastSuccessAt = now;
    this.probeDelay = FIRST_PROBE_MS;
    this.probes = 0;
  }

  /** The operator stopped this one: leave it alone. */
  forget(id: string): void {
    this.rows.delete(id);
  }

  /** Is there anything left that a later `due` could hand out? (The caller's timer only runs while there is.) */
  pending(view: (id: string, hash: string) => RowView): boolean {
    return Array.from(this.rows).some(([id, row]) =>
      row.strikes < MAX_STRIKES && view(id, row.hash) !== 'gone' && (this.lastSuccessAt > row.failedAt || this.probes < MAX_PROBES));
  }

  due(now: number, view: (id: string, hash: string) => RowView): DueRows<T> | null {
    const ready: Array<[string, Failed<T>]> = [];
    for (const [id, row] of Array.from(this.rows)) {
      const state = view(id, row.hash);
      if (state === 'gone') this.rows.delete(id);
      else if (state === 'retry' && row.strikes < MAX_STRIKES) ready.push([id, row]);
    }
    const pick = (list: Array<[string, Failed<T>]>) => list.map(([id, row]) => ({ id, request: row.request }));

    const worked = ready.filter(([, row]) => this.lastSuccessAt > row.failedAt);
    if (worked.length) return { kind: 'catch-up', rows: pick(worked.slice(0, RETRY_BATCH)) };

    if (!ready.length || this.probes >= MAX_PROBES || now - this.lastFailureAt < this.probeDelay) return null;
    this.probes++;
    this.probeDelay = Math.min(this.probeDelay * 2, MAX_PROBE_MS);
    this.lastFailureAt = now; // the wait starts again, also while this one is still on its way
    // The one that has waited longest, so the tries go round all of them.
    const oldest = ready.reduce((a, b) => (b[1].failedAt < a[1].failedAt ? b : a));
    return { kind: 'probe', rows: pick([oldest]) };
  }
}
