import { describe, it, expect } from 'vitest';
import { correctionEffort, songsSung } from '../../client/src/lib/sermon/service-record.js';
import { parseServiceRecord } from '../../server/lib/service-record-request.js';
import { combineParts } from '../../server/lib/service-parts.js';
import { restoreSessionId } from '../../client/src/lib/sermon/segment-store.js';
import { PipelineStats } from '../../client/src/lib/sermon/pipeline-stats.js';

const state = (rows: object[]) => ({ ids: rows.map((_, i) => String(i)), byId: Object.fromEntries(rows.map((r, i) => [String(i), r])) }) as never;

describe('service record', () => {
  it('counts corrected rows and leaves lyrics out', () => {
    const s = state([
      { asrText: 'here zijn we', sourceText: 'Here, zijn we nu', translatedText: 'Lord', machineText: 'here', manualOverride: true },
      { asrText: 'amen', sourceText: 'amen', translatedText: 'Amen', machineText: 'Amen', manualOverride: false },
      { asrText: '', sourceText: '', translatedText: 'typed', manualOverride: true },
      { asrText: 'lied', sourceText: 'lied', translatedText: 'song', lyrics: { part: 'title', songId: '7', title: 'Song' } },
    ]);
    expect(correctionEffort(s)).toEqual({ nlRows: 2, nlEdited: 1, enRows: 2, enEdited: 1 });
    expect(songsSung(s)).toEqual([{ songId: '7', title: 'Song' }]);
  });

  it('totals reliability over the whole page', () => {
    const p = new PipelineStats();
    p.chunkSent(0, 0);
    p.chunkSent(1, 0);
    p.chunkProgress(2, 3000);
    p.translateOk(100);
    p.translateError(true, 0);
    p.micFailover();
    expect(p.serviceTotals()).toMatchObject({ chunks: 2, worstDelayMs: 3000, translations: 2, translationFailures: 1, failedRows: 0, rateLimited: 1, micFailovers: 1 });
  });

  it('counts failed rows apart from failed calls', () => {
    const p = new PipelineStats();
    p.translateOk(100);
    for (let i = 0; i < 5; i++) p.rowError(false, 0);
    expect(p.serviceTotals()).toMatchObject({ translations: 1, translationFailures: 0, failedRows: 5 });
  });

  it('adds up two page loads of one service', () => {
    const r = { chunks: 10, typicalDelayMs: 2000, worstDelayMs: 4000, translations: 5, translationFailures: 1, failedRows: 0, rateLimited: 0, reconnects: 1, micFailovers: 0 };
    const whole = combineParts([{ recordingSeconds: 600, reliability: r }, { recordingSeconds: 300, reliability: { ...r, chunks: 30, typicalDelayMs: 4000, worstDelayMs: 9000 } }]);
    expect(whole.recordingSeconds).toBe(900);
    expect(whole.reliability).toMatchObject({ chunks: 40, typicalDelayMs: 3500, worstDelayMs: 9000, translations: 10, reconnects: 2 });
  });

  it('continues the old session only for a recent restore onto an empty grid', () => {
    const page = { ids: [], sessionId: 'new' } as never;
    const hour = 3_600_000;
    expect(restoreSessionId({ sessionId: 'old' }, 0, page, hour)).toBe('old');
    expect(restoreSessionId({ sessionId: 'old' }, 0, page, 7 * hour)).toBe('new');
    expect(restoreSessionId({ sessionId: 'old' }, 0, { ids: ['a'], sessionId: 'new' } as never, hour)).toBe('new');
  });

  it('retypes what the page sends and refuses a bad date', () => {
    expect(parseServiceRecord({ serviceDate: 'today' })).toBeNull();
    const r = parseServiceRecord({ serviceDate: '2026-12-06', correction: { nlRows: 'x' }, songs: [{ title: 'no id' }] });
    expect(r?.correction.nlRows).toBe(0);
    expect(r?.songs).toEqual([]);
  });
});
