import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateCsvRows } from '../../server/lib/glossary-file.js';
import { parseGlossaryCsv, readGlossaryRecords } from '../../server/lib/glossary-parse.js';
import { cleanTerm, parseDraftReply, parseReviewReply, draftTerms, reviewBatch } from '../../server/lib/glossary-lang-draft.js';
import { draftForNewRow, reviewDrafts, applyReview } from '../../server/lib/glossary-lang-service.js';

const HEADER = 'Nederlands,Engels,Categorie,Notitie,Hindi,Tamil,Chinese (Simplified),Chinese (Traditional)\n';
const CSV = HEADER
  + 'Heiland,Savior,Theologisch,"note, with comma",उद्धारकर्ता,இரட்சகர்,救主,救主\n'
  + 'Genade,Grace,Theologisch,,,,,\n'
  + 'Verbond,Covenant,Theologisch,,वाचा,உடன்படிக்கை,约,約\r\n';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-')); process.env.GLOSSARY_DIR = dir; fs.writeFileSync(path.join(dir, 't.csv'), CSV); });
afterEach(() => { delete process.env.GLOSSARY_DIR; fs.rmSync(dir, { recursive: true, force: true }); });
const read = () => fs.readFileSync(path.join(dir, 't.csv'), 'utf8');

describe('cleanTerm', () => {
  it('requires the language\'s own script and one line', () => {
    expect(cleanTerm('hi', 'उद्धारकर्ता')).toBe('उद्धारकर्ता');
    expect(cleanTerm('hi', 'savior')).toBe('');
    expect(cleanTerm('ta', 'உடன்படிக்கை')).toBe('உடன்படிக்கை');
    expect(cleanTerm('zh', '救主')).toBe('救主');
    expect(cleanTerm('zh', 42)).toBe('');
    expect(cleanTerm('zh', '救\n主')).toBe('救 主');
  });
});

describe('Status column', () => {
  it('is read and counted', () => {
    const text = HEADER.trimEnd() + ',Status\nHeiland,Savior,Theologisch,,उ,இ,救,救,ai-draft\nGenade,Grace,Theologisch,,,,,,\nVerbond,Covenant,Theologisch,,वा,உ,约,約,checked\n';
    const p = parseGlossaryCsv(text);
    expect(p.statusCounts).toEqual({ 'ai-draft': 1, 'ai-reviewed': 0, checked: 1, unmarked: 0 });
    expect(p.warnings.join()).not.toContain('Unknown CSV column');
    expect(readGlossaryRecords(text).records[0].status).toBe('ai-draft');
  });
});

describe('updateCsvRows', () => {
  it('changes only the matched row, adds the column, keeps other rows byte for byte', () => {
    const r = updateCsvRows('t.csv', [{ match: { nl: 'Genade', en: 'Grace', category: 'Theologisch' }, set: { Status: 'ai-draft', Hindi: 'अनुग्रह' } }]);
    expect(r).toEqual({ updated: 1, notFound: 0 });
    const lines = read().split('\n');
    expect(lines[0]).toBe(HEADER.trimEnd() + ',Status');
    expect(lines[1]).toBe('Heiland,Savior,Theologisch,"note, with comma",उद्धारकर्ता,இரட்சகர்,救主,救主');
    expect(lines[2]).toBe('Genade,Grace,Theologisch,,अनुग्रह,,,,ai-draft');
    expect(lines[3]).toBe('Verbond,Covenant,Theologisch,,वाचा,உடன்படிக்கை,约,約\r');
  });
  it('reports rows it cannot find and writes nothing then', () => {
    const before = read();
    expect(updateCsvRows('t.csv', [{ match: { nl: 'X', en: 'Y', category: 'Theologisch' }, set: { Status: 'ai-draft' } }])).toEqual({ updated: 0, notFound: 1 });
    expect(read()).toBe(before);
  });
  it('refuses when the file changed since it was read', () => {
    expect(() => updateCsvRows('t.csv', [], { expectedMtimeMs: 1 })).toThrow(/changed/);
  });
  it('refuses unsafe names', () => {
    expect(() => updateCsvRows('../x.csv', [])).toThrow();
  });
});

describe('draft', () => {
  it('keeps only usable cells', async () => {
    expect(parseDraftReply('{"hi":"अनुग्रह","ta":"grace","zh":"恩典","zh-TW":""}')).toEqual({ hi: 'अनुग्रह', zh: '恩典' });
    expect(parseDraftReply('not json')).toEqual({});
    const calls: string[] = [];
    const terms = await draftTerms({ nl: 'Genade', en: 'Grace', category: 'Theologisch', note: '' }, async (_s, u) => { calls.push(u); return '{"hi":"अनुग्रह"}'; });
    expect(terms).toEqual({ hi: 'अनुग्रह' });
    expect(calls[0]).toContain('English: Grace');
  });

  it('draftForNewRow fills the row and marks it ai-draft', async () => {
    const out = await draftForNewRow('t.csv', { nl: 'Genade', en: 'Grace', category: 'Theologisch' },
      async () => '{"hi":"अनुग्रह","ta":"கிருபை","zh":"恩典","zh-TW":"恩典"}');
    expect(out.ok).toBe(true);
    expect(read()).toContain('Genade,Grace,Theologisch,,अनुग्रह,கிருபை,恩典,恩典,ai-draft');
  });

  it('draftForNewRow reports a model failure and leaves the file alone', async () => {
    const before = read();
    const out = await draftForNewRow('t.csv', { nl: 'Genade', en: 'Grace', category: 'Theologisch' }, async () => { throw new Error('boom'); });
    expect(out.ok).toBe(false);
    expect(read()).toBe(before);
  });
});

describe('review', () => {
  const rows = [
    { nl: 'Heiland', en: 'Savior', category: 'Theologisch', note: '', lang: { hi: 'उद्धारकर्ता', zh: '救主' } },
    { nl: 'Verbond', en: 'Covenant', category: 'Theologisch', note: '', lang: { ta: 'உடன்படிக்கை' } },
  ];
  it('parses ok / change verdicts and drops unusable suggestions', () => {
    const reply = JSON.stringify({ rows: [
      { n: 1, ok: true },
      { n: 2, ok: false, changes: [{ lang: 'ta', suggested: 'ஒப்பந்தம்', reason: 'x' }, { lang: 'hi', suggested: 'latin' }, { lang: 'xx', suggested: 'ஒ' }] },
      { n: 9, ok: true },
    ] });
    const v = parseReviewReply(reply, rows);
    expect(v).toHaveLength(2);
    expect(v[0]).toEqual({ index: 0, changes: [] });
    expect(v[1].changes).toEqual([{ lang: 'ta', current: 'உடன்படிக்கை', suggested: 'ஒப்பந்தம்', reason: 'x' }]);
  });
  it('a suggestion equal to the current term is not a change', () => {
    expect(parseReviewReply('{"rows":[{"n":1,"ok":false,"changes":[{"lang":"zh","suggested":"救主"}]}]}', rows)).toEqual([]);
  });
  it('reviewBatch of nothing makes no call', async () => {
    expect(await reviewBatch([], async () => { throw new Error('no'); })).toEqual([]);
  });

  it('end to end: proposals, then apply marks reviewed and replaces only accepted terms', async () => {
    updateCsvRows('t.csv', [
      { match: { nl: 'Heiland', en: 'Savior', category: 'Theologisch' }, set: { Status: 'ai-draft' } },
      { match: { nl: 'Verbond', en: 'Covenant', category: 'Theologisch' }, set: { Status: 'ai-draft' } },
    ]);
    const run = await reviewDrafts('t.csv', async () => JSON.stringify({ rows: [
      { n: 1, ok: true },
      { n: 2, ok: false, changes: [{ lang: 'zh', suggested: '盟约', reason: 'standard' }] },
    ] }));
    expect(run.okRows.map(r => r.nl)).toEqual(['Heiland']);
    expect(run.proposals[0].nl).toBe('Verbond');
    const res = applyReview('t.csv', run.mtimeMs, [
      { ...run.okRows[0], accept: {} },
      { nl: 'Verbond', en: 'Covenant', category: 'Theologisch', accept: { zh: '盟约' } },
    ]);
    expect(res.updated).toBe(2);
    const rec = readGlossaryRecords(read()).records;
    expect(rec.map(r => r.status)).toEqual(['ai-reviewed', undefined, 'ai-reviewed']);
    expect(rec[2].lang.zh).toBe('盟约');
    expect(rec[2].lang['zh-TW']).toBe('約');
  });
});
