import { describe, it, expect } from 'vitest';
import { rowsInRecording, tokenize, originalWords } from '../../scripts/lib/edit-align';

const score = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ');
const words = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');
const asr = tokenize(originalWords([{ start: 0, secs: 10, text: words('said', 60), deliveredAt: 0 }]), score);
const row = (index: number, sourceText: string) => ({ index, sourceText });

describe('rowsInRecording', () => {
  it('drops a long stretch of rows the audio does not hold, with the short rows inside it', () => {
    const rows = [row(0, words('other', 30)), row(1, 'amen'), row(2, words('more', 30)), row(3, words('said', 60))];
    const { kept, left } = rowsInRecording(rows, asr, score);
    expect(kept.map(r => r.index)).toEqual([3]);
    expect(left).toEqual({ rows: 3, words: 61 });
  });

  it('keeps edited rows and a short row typed by hand', () => {
    const edited = words('said', 60).replace('said10', 'changed');
    const rows = [row(0, edited), row(1, words('typed', 12))];
    expect(rowsInRecording(rows, asr, score).kept).toHaveLength(2);
  });

  it('leaves a recording whose rows all belong to it alone', () => {
    expect(rowsInRecording([row(0, words('said', 60))], asr, score).left).toEqual({ rows: 0, words: 0 });
  });
});
