import { describe, it, expect } from 'vitest';
import { ActivityTracker } from '../../client/src/lib/sermon/activity';
import { buildAnalysisRows, formatDuration, formatUsd } from '../../client/src/lib/sermon/stats-client';
import { createSegment } from '../../client/src/lib/sermon/segment-model';

describe('ActivityTracker', () => {
  it('counts recording time without pauses or the gap between recordings', () => {
    const t = new ActivityTracker();
    t.forSession('s1');
    t.begin(0);
    t.end(60_000); // pause after 60 s
    t.begin(120_000); // resume
    t.end(180_000); // stop: another 60 s
    t.begin(1_000_000); // a second recording, still running
    expect(t.seconds(1_030_000)).toBe(60 + 60 + 30);
    expect(t.intervals(1_030_000)).toHaveLength(3);
  });

  it('ignores a second begin, an end without a begin, and zero-length periods', () => {
    const t = new ActivityTracker();
    t.forSession('s');
    t.end(5);
    t.begin(10);
    t.begin(50); // already recording: the period keeps its first start
    t.end(1010);
    t.begin(2000);
    t.end(2000);
    expect(t.intervals(5000)).toEqual([{ from: 10, to: 1010 }]);
  });

  it('starts empty for a new service (new session id) and says which service it holds', () => {
    const t = new ActivityTracker();
    t.forSession('a');
    t.begin(0); t.end(1000);
    expect(t.matches('a')).toBe(true);
    expect(t.matches('b')).toBe(false);
    t.forSession('b');
    expect(t.intervals(5000)).toEqual([]);
    t.forSession('b'); // same session again: nothing is lost
    t.begin(2000); t.end(3000);
    t.forSession('b');
    expect(t.seconds(9000)).toBe(1);
  });
});

describe('stats client helpers', () => {
  it('formats durations and dollars for people', () => {
    expect(formatDuration(null)).toBe('–');
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(425)).toBe('7 min 05 s');
    expect(formatDuration(4320)).toBe('1 h 12 min');
    expect(formatUsd(null)).toBe('–');
    expect(formatUsd(0.01234)).toBe('$0.0123');
    expect(formatUsd(3.5)).toBe('$3.50');
  });

  it('turns the page into analysis rows with both languages and the time the row was written', () => {
    const a = createSegment({ id: 'a', index: 0, sourceText: 'Hallo', startTime: 0, endTime: 0, now: 1000 });
    const b = { ...createSegment({ id: 'b', index: 1, sourceText: 'Lied', startTime: 0, endTime: 0, now: 2000 }), translatedText: '# Song', lyrics: { part: 'title' as const, title: 'Song' } };
    const rows = buildAnalysisRows({ ids: ['a', 'b'], byId: { a: { ...a, translatedText: 'Hello', asrAt: 1500 }, b } as never, nextSeq: 2, sessionId: 's', activeReading: null } as never);
    expect(rows[0]).toEqual({ i: 0, nl: 'Hallo', en: 'Hello', t0: 1000, t1: 1500 });
    expect(rows[1]).toMatchObject({ i: 1, nl: 'Lied', en: '# Song', lyrics: true });
  });
});
