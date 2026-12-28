import { describe, it, expect } from 'vitest';
import {
  transcriptRows, selectItems, shuffle, seededRandom, damage, penalty, per1000,
  judgeUserMessage, parseVerdict, buildSheet,
} from '../../scripts/lib/listener-eval';

const md = '# Title\n\n*Sunday*\n\n- Romeinen 15\n\n---\n\n## Song title here\n\n> For God so loved the world, **truly**.\n\nShort one.\n';

describe('transcript rows', () => {
  it('skips the header and strips markdown', () => {
    expect(transcriptRows(md)).toEqual(['Song title here', 'For God so loved the world, truly.', 'Short one.']);
  });
});

describe('selectItems', () => {
  const rows = Array.from({ length: 30 }, (_, i) => `this is row number ${i} of the sermon`);
  const files = [{ name: 'a', rows }];
  it('picks n rows, the same for the same seed, in reading order with context', () => {
    const items = selectItems(files, 9, 3);
    expect(items).toHaveLength(9);
    expect(selectItems(files, 9, 3)).toEqual(items);
    const at = items.map(i => Number(i.id.split('#')[1]));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(items[items.length - 1].before).toEqual(rows.slice(at[8] - 2, at[8]));
  });
  it('leaves out very short rows', () => {
    expect(selectItems([{ name: 'a', rows: ['Amen.', 'Yes it is.'] }], 5)).toEqual([]);
  });
});

describe('scoring', () => {
  it('weights severities per 1000 words', () => {
    const e = (severity: 'minor' | 'major' | 'critical') => ({ type: 'meaning', severity, quote: '', explanation: '' });
    expect(penalty([e('minor'), e('major'), e('critical')])).toBe(16);
    expect(per1000(16, 200)).toBe(80);
  });
  it('damages a translation by cutting it in half', () => {
    expect(damage('one two three four')).toBe('one two');
  });
  it('shuffle keeps every value', () => {
    expect(shuffle([1, 2, 3, 4], seededRandom(5)).sort()).toEqual([1, 2, 3, 4]);
  });
});

describe('judge', () => {
  it('labels versions without naming the runs', () => {
    const msg = judgeUserMessage({ id: 'x', text: 'Hi', before: [] }, ['one', 'two']);
    expect(msg).toContain('<TRANSLATION label="A">\none');
    expect(msg).toContain('<TRANSLATION label="B">\ntwo');
  });
  it('returns the error lists in the order given, and rejects a missing label', () => {
    const json = JSON.stringify({ versions: [{ label: 'B', errors: [] }, { label: 'A', errors: [{ severity: 'minor' }] }] });
    expect(parseVerdict(json, 2)[0]).toHaveLength(1);
    expect(() => parseVerdict(json, 3)).toThrow(/C/);
  });
});

describe('buildSheet', () => {
  it('hides which run is which and records it in the key', () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ english: `line ${i}`, first: 'F', second: 'S' }));
    const { sheet, key } = buildSheet(rows, ['luna', 'sol'], 2);
    expect(sheet).not.toContain('luna');
    expect(sheet).not.toContain('sol');
    expect(key.split('\n').filter(l => /^\d+\./.test(l))).toHaveLength(6);
  });
});
