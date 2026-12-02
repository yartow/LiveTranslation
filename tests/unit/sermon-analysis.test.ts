import { describe, it, expect, vi, beforeEach } from 'vitest';

const model = vi.hoisted(() => ({ replies: [] as string[], prompts: [] as string[] }));
vi.mock('../../server/lib/sermon-summary', async () => {
  const actual = await vi.importActual<typeof import('../../server/lib/sermon-summary')>('../../server/lib/sermon-summary');
  return { ...actual, callSummaryModel: vi.fn(async (_system: string, user: string) => { model.prompts.push(user); return model.replies.shift() ?? '{}'; }) };
});

import {
  activeOverlapSeconds, analyseService, countWords, parseAnalysis, tagsFrom, type AnalysisRow,
} from '../../server/lib/sermon-analysis';
import { parseAnalysisRequest } from '../../server/lib/analysis-request';
import { saveAnalysis, statsFor } from '../../server/lib/stats-service';
import { openStatsDb } from '../../server/lib/stats-db';
import { resetUsageForTests } from '../../server/lib/usage-meter';

beforeEach(() => { model.replies = []; model.prompts = []; resetUsageForTests(); });

describe('small helpers', () => {
  it('counts words the way a person does', () => {
    expect(countWords('Dit is een preek, over genade.')).toBe(6);
    expect(countWords('  — … ')).toBe(0);
    expect(countWords("Wat is 't? Één woord")).toBe(5);
  });
  it('counts only the time the recording was active', () => {
    const active = [{ from: 0, to: 600_000 }, { from: 900_000, to: 1_500_000 }]; // a 5 minute pause between
    expect(activeOverlapSeconds(active, 300_000, 1_200_000)).toBe(300 + 300);
    expect(activeOverlapSeconds(active, 600_000, 900_000)).toBe(0);
    expect(activeOverlapSeconds([], 0, 1000)).toBe(0);
  });
});

describe('parseAnalysis', () => {
  it('normalises tags to short lowercase English words, without duplicates', () => {
    const a = parseAnalysis(`Sure!\n{"mainTheme":"Perseverance in Suffering!","themes":["Faith","faith","Grace"],"topics":["The Race ","${'x'.repeat(200)}"],"motifs":[],"bibleBooks":["Hebrews"],"preacher":"Unknown","summary":" A  message. "}`);
    expect(a.mainTheme).toBe('perseverance in suffering');
    expect(a.themes).toEqual(['faith', 'grace']);
    expect(a.topics[0]).toBe('the race');
    expect(a.topics[1]).toHaveLength(60);
    expect(a.preacher).toBe('');
    expect(a.summary).toBe('A message.');
  });
  it('refuses a reply that says nothing about the sermon', () => {
    expect(() => parseAnalysis('{"preacher":"X"}')).toThrow();
    expect(() => parseAnalysis('not json')).toThrow();
  });
  it('turns the analysis into weighted tag rows, the main theme first', () => {
    const t = tagsFrom(parseAnalysis('{"mainTheme":"grace","themes":["grace","hope"],"topics":["a","b"],"bibleBooks":["hebrews"]}'));
    expect(t.filter(x => x.kind === 'theme')).toEqual([{ kind: 'theme', value: 'grace', weight: 1 }, { kind: 'theme', value: 'hope', weight: 0.9 }]);
    expect(t.filter(x => x.kind === 'topic').map(x => x.value)).toEqual(['a', 'b']);
    expect(t.find(x => x.kind === 'bible_book')?.value).toBe('hebrews');
  });
});

const rows = (): AnalysisRow[] => [
  { i: 0, nl: 'Welkom allemaal.', en: 'Welcome everyone.', t0: 1_000_000, t1: 1_010_000 },
  { i: 1, nl: 'Laten we Hebreeën lezen.', en: 'Let us read Hebrews.', t0: 1_100_000, t1: 1_110_000 },
  { i: 2, nl: 'Laten wij de wedloop lopen met volharding.', en: 'Let us run the race with perseverance.', t0: 1_200_000, t1: 1_300_000 },
  { i: 3, nl: 'Genade is genoeg.', en: 'Grace is enough.', t0: 1_400_000, t1: 1_500_000 },
  { i: 4, nl: 'Amen. Tot ziens.', en: 'Amen. Goodbye.', t0: 1_600_000, t1: 1_610_000 },
];
const opts = { provider: 'openai' as const };

describe('analyseService', () => {
  it('finds the sermon, measures it without the pause and counts its words', async () => {
    model.replies = [
      '{"start":3,"end":4,"confidence":"high","reason":"r","before":"b","after":"a","bibleText":"Hebrews 12"}',
      '{"mainTheme":"perseverance","themes":["faith"],"topics":["the race"],"motifs":["running"],"bibleBooks":["hebrews"],"preacher":"Rev. Smith","summary":"S."}',
    ];
    // pause from 1_300_000 to 1_400_000 inside the sermon (rows 2-3: 1_200_000 .. 1_500_000)
    const activity = [{ from: 900_000, to: 1_300_000 }, { from: 1_400_000, to: 2_000_000 }];
    const r = await analyseService({ rows: rows(), activity, recordingSeconds: 1100, typedPreacher: '' }, opts);
    expect(r).toMatchObject({ sermonRowFirst: 2, sermonRowLast: 3, sermonWordsNl: 10, sermonWordsEn: 10, sermonTiming: 'measured', boundaryConfidence: 'high', preacher: 'Rev. Smith', preacherSource: 'guessed' });
    expect(r.sermonSeconds).toBe(200); // 300 s from first row start to last row end, minus the 100 s pause
    // the second call saw only the sermon rows
    expect(model.prompts[1]).toContain('perseverance');
    expect(model.prompts[1]).not.toContain('Welcome everyone');
    expect(model.prompts[1]).not.toContain('Goodbye');
  });

  it('prefers the typed preacher and falls back to wall clock time without recording intervals', async () => {
    model.replies = [
      '{"start":1,"end":2,"confidence":"low","reason":"","before":"","after":"","bibleText":""}',
      '{"mainTheme":"grace","preacher":"Someone else"}',
    ];
    const r = await analyseService({ rows: rows(), activity: [], recordingSeconds: null, typedPreacher: 'A. Typed' }, opts);
    expect(r.preacher).toBe('A. Typed');
    expect(r.preacherSource).toBe('typed');
    expect(r.sermonTiming).toBe('estimated');
    expect(r.sermonSeconds).toBe(110);
  });

  it('leaves lyrics rows out of the word count and the timing stays null without timestamps', async () => {
    model.replies = ['{"start":1,"end":2,"confidence":"high"}', '{"mainTheme":"x"}'];
    const r = await analyseService({
      rows: [{ i: 0, nl: 'een twee', en: 'one two', lyrics: true }, { i: 1, nl: 'drie vier vijf', en: 'three four five' }],
      activity: [], recordingSeconds: null, typedPreacher: '',
    }, opts);
    expect(r.sermonWordsEn).toBe(3);
    expect(r.sermonSeconds).toBeNull();
    expect(r.sermonTiming).toBe('');
  });

  it('says so when there is no English yet', async () => {
    await expect(analyseService({ rows: [{ i: 0, nl: 'a', en: '  ' }], activity: [], recordingSeconds: null, typedPreacher: '' }, opts)).rejects.toThrow(/no translated text/i);
  });
});

describe('request parsing and storage', () => {
  it('re-types the body field by field and rejects an empty or oversized one', () => {
    expect(parseAnalysisRequest({ rows: [] })).toBeNull();
    expect(parseAnalysisRequest({ rows: new Array(5001).fill({}) })).toBeNull();
    const p = parseAnalysisRequest({
      rows: [{ i: 0, nl: 5, en: 'x', t0: -3, t1: 12345, lyrics: 'yes', extra: 1 }],
      activity: [{ from: 5, to: 4 }, { from: 5, to: 9 }, 'junk'],
      recordingSeconds: 12.5, serviceDate: '2026-11-29', serviceContext: { preacher: ' A ', title: 'T' },
    })!;
    expect(p.analysis.rows[0]).toEqual({ i: 0, nl: '', en: 'x', t0: undefined, t1: 12345 });
    expect(p.analysis.activity).toEqual([{ from: 5, to: 9 }]);
    expect(p.analysis.recordingSeconds).toBe(12.5);
    expect(p.analysis.typedPreacher).toBe(' A ');
    expect(p.serviceDate).toBe('2026-11-29');
    expect(parseAnalysisRequest({ rows: [{ en: 'x' }], serviceDate: 'tomorrow' })!.serviceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('stores an analysis as the service record and replaces it on a second run', async () => {
    const db = openStatsDb(':memory:');
    model.replies = ['{"start":1,"end":2,"confidence":"high"}', '{"mainTheme":"grace","topics":["a"],"summary":"S"}'];
    const result = await analyseService({ rows: rows().slice(0, 2), activity: [], recordingSeconds: 60, typedPreacher: 'P' }, opts);
    const meta = { serviceDate: '2026-11-29', title: 'T', passages: 'Hebreeën 12', recordingSeconds: 60, provider: 'openai', model: 'gpt-4o-mini' };
    const stored = saveAnalysis('svc', result, meta, db);
    expect(stored.stored).toBe(true);
    expect(stored.service).toMatchObject({ id: 'svc', title: 'T', preacher: 'P', preacherSource: 'typed', recordingSeconds: 60, mainTheme: 'grace', analysisModel: 'gpt-4o-mini' });
    expect(stored.tags.map(t => t.value)).toEqual(expect.arrayContaining(['grace', 'a']));

    model.replies = ['{"start":1,"end":2,"confidence":"high"}', '{"mainTheme":"hope"}'];
    const again = saveAnalysis('svc', await analyseService({ rows: rows().slice(0, 2), activity: [], recordingSeconds: 60, typedPreacher: 'P' }, opts), meta, db);
    expect(again.tags.map(t => t.value)).toEqual(['hope']);
    expect(statsFor('svc', db).service?.mainTheme).toBe('hope');
    db.close();
  });
});
