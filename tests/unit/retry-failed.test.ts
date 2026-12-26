import { describe, it, expect } from 'vitest';
import { FailedRows, FIRST_PROBE_MS, MAX_PROBE_MS, MAX_PROBES, MAX_STRIKES, RETRY_BATCH, type RowView } from '../../client/src/lib/sermon/retry-failed.js';

const red = (): RowView => 'retry';
const rows = (n: number, at = 1000) => {
  const f = new FailedRows<string>();
  for (let i = 0; i < n; i++) f.failed(`r${i}`, `h${i}`, `request ${i}`, at + i);
  return f;
};

describe('FailedRows — while nothing works', () => {
  it('waits, then tries one row only, with the request it was sent with', () => {
    const f = rows(5);
    const last = 1004;
    expect(f.due(last + FIRST_PROBE_MS - 1, red)).toBeNull();
    expect(f.due(last + FIRST_PROBE_MS, red)).toEqual({ kind: 'probe', rows: [{ id: 'r0', request: 'request 0' }] });
    expect(f.due(last + FIRST_PROBE_MS + 400, red)).toBeNull();
  });

  it('goes round the rows and never waits longer than the maximum', () => {
    const f = rows(3);
    let now = 1002;
    const tried: string[] = [];
    for (let i = 0; i < 6; i++) {
      now += MAX_PROBE_MS;
      const [row] = f.due(now, red)!.rows;
      tried.push(row.id);
      f.failed(row.id, `h${row.id.slice(1)}`, row.request, now);
    }
    expect(tried).toEqual(['r0', 'r1', 'r2', 'r0', 'r1', 'r2']);
  });

  it('gives up after about half an hour', () => {
    const f = rows(1);
    let now = 1000;
    for (let i = 0; i < MAX_PROBES; i++) {
      now += MAX_PROBE_MS;
      expect(f.due(now, red)).not.toBeNull();
      f.failed('r0', 'h0', 'request 0', now);
    }
    expect(f.due(now + MAX_PROBE_MS, red)).toBeNull();
    expect(f.pending(red)).toBe(false);
  });
});

describe('FailedRows — once a translation works again', () => {
  it('hands out the rest at once, a few at a time', () => {
    const f = rows(RETRY_BATCH + 2);
    f.serviceWorks(2000);
    const first = f.due(2000, red)!;
    expect(first.kind).toBe('catch-up');
    expect(first.rows.map(r => r.id)).toEqual(['r0', 'r1', 'r2']);
    // They are translated: they are 'gone' from then on.
    const done = new Set(first.rows.map(r => r.id));
    const view = (id: string): RowView => (done.has(id) ? 'gone' : 'retry');
    expect(f.due(2400, view)!.rows.map(r => r.id)).toEqual(['r3', 'r4']);
  });

  it('leaves a row alone that keeps failing while others succeed', () => {
    const f = rows(1);
    let now = 2000;
    for (let i = 0; i < MAX_STRIKES; i++) {
      f.serviceWorks(now);
      expect(f.due(now + 1, red)!.kind).toBe('catch-up');
      f.failed('r0', 'h0', 'request 0', now + 100);
      now += 1000;
    }
    f.serviceWorks(now);
    expect(f.due(now + 1, red)).toBeNull();
    expect(f.pending(red)).toBe(false);
  });

  it('gives a row whose text changed a clean start', () => {
    const f = rows(1);
    for (let i = 0; i < MAX_STRIKES; i++) {
      f.serviceWorks(2000 + i * 1000);
      f.failed('r0', 'h0', 'request 0', 2100 + i * 1000);
    }
    expect(f.pending(red)).toBe(false);
    f.failed('r0', 'other text', 'new request', 9000);
    expect(f.pending(red)).toBe(true);
  });
});

describe('FailedRows — rows that are no longer red', () => {
  it('forgets a row that was edited, fixed or deleted', () => {
    const f = rows(2);
    const view = (id: string): RowView => (id === 'r0' ? 'gone' : 'retry');
    expect(f.due(1001 + FIRST_PROBE_MS, view)!.rows.map(r => r.id)).toEqual(['r1']);
    f.forget('r1');
    expect(f.pending(red)).toBe(false);
  });

  it('keeps a row that is being translated, without handing it out again', () => {
    const f = rows(1);
    f.serviceWorks(2000);
    expect(f.due(2001, () => 'busy')).toBeNull();
    expect(f.pending(() => 'busy')).toBe(true);
  });
});
