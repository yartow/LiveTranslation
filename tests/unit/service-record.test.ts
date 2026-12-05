import { describe, it, expect } from 'vitest';
import { correctionEffort, songsSung } from '../../client/src/lib/sermon/service-record.js';
import { parseServiceRecord } from '../../server/lib/service-record-request.js';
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
    expect(p.serviceTotals()).toMatchObject({ chunks: 2, worstDelayMs: 3000, translations: 2, translationFailures: 1, rateLimited: 1, micFailovers: 1 });
  });

  it('retypes what the page sends and refuses a bad date', () => {
    expect(parseServiceRecord({ serviceDate: 'today' })).toBeNull();
    const r = parseServiceRecord({ serviceDate: '2026-12-06', correction: { nlRows: 'x' }, songs: [{ title: 'no id' }] });
    expect(r?.correction.nlRows).toBe(0);
    expect(r?.songs).toEqual([]);
  });
});
