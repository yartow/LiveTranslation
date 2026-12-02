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
import { BIBLE_BOOK_NAMES, CHAPTER_COUNTS, bookNumberFor, chapterExists, passageLabel } from '../../shared/bible-book-names';
import { BIBLE_BOOKS } from '../../client/src/lib/sermon/bible-books.generated';
import { plannedPassageRefs } from '../../client/src/lib/sermon/stats-client';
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
    const a = parseAnalysis(`Sure!\n{"mainTheme":"Perseverance in Suffering!","themes":["Faith","faith","Grace"],"topics":["The Race ","${'x'.repeat(200)}"],"motifs":[],"biblePassages":[{"book":"Hebrews","chapter":12,"verseStart":1,"verseEnd":3,"role":"main"}],"preacher":"Unknown","summary":" A  message. "}`);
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
    const t = tagsFrom(parseAnalysis('{"mainTheme":"grace","themes":["grace","hope"],"topics":["a","b"],"biblePassages":[{"book":"hebrews","chapter":12,"role":"main"},{"book":"Psalm","chapter":23,"verseStart":1,"role":"quoted"}]}'));
    expect(t.filter(x => x.kind === 'theme')).toEqual([{ kind: 'theme', value: 'grace', weight: 1 }, { kind: 'theme', value: 'hope', weight: 0.9 }]);
    expect(t.filter(x => x.kind === 'topic').map(x => x.value)).toEqual(['a', 'b']);
    expect(t.filter(x => x.kind === 'bible_book').map(x => x.value)).toEqual(['hebrews', 'psalms']);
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
      '{"mainTheme":"perseverance","themes":["faith"],"topics":["the race"],"motifs":["running"],"biblePassages":[{"book":"Hebrews","chapter":12}],"preacher":"Rev. Smith","summary":"S."}',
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

describe('Bible passages: book AND chapter', () => {
  it('uses the same 66 books, in the same order, as the generated table', () => {
    expect(BIBLE_BOOK_NAMES).toEqual(BIBLE_BOOKS.map(b => b.en));
    BIBLE_BOOKS.forEach(b => expect(bookNumberFor(b.en)).toBe(b.n));
  });

  it('reads the model\'s book names loosely', () => {
    expect(bookNumberFor('romans')).toBe(45);
    expect(bookNumberFor('Psalm')).toBe(19);
    expect(bookNumberFor('1st John')).toBe(62);
    expect(bookNumberFor('II Kings')).toBe(12);
    expect(bookNumberFor('Song of Songs')).toBe(22);
    expect(bookNumberFor('Revelations')).toBe(66);
    expect(bookNumberFor('Hezekiah')).toBeNull();
  });

  it('also reads written-out numbers and long titles', () => {
    expect(bookNumberFor('First Corinthians')).toBe(46);
    expect(bookNumberFor('Second Peter')).toBe(61);
    expect(bookNumberFor('Third John')).toBe(64);
    expect(bookNumberFor('2nd Timothy')).toBe(55);
    expect(bookNumberFor('The Psalms')).toBe(19);
    expect(bookNumberFor('The Book of Psalms')).toBe(19);
    expect(bookNumberFor('Acts of the Apostles')).toBe(44);
    expect(bookNumberFor('Revelation of Jesus Christ')).toBe(66);
    expect(bookNumberFor('The Second Book of Kings')).toBe(12);
    expect(bookNumberFor('John')).toBe(43);
    expect(bookNumberFor('Jude')).toBe(65);
    expect(bookNumberFor('I Samuel')).toBe(9);
  });

  it('knows how many chapters each book has', () => {
    expect(CHAPTER_COUNTS).toHaveLength(66);
    expect(CHAPTER_COUNTS.reduce((a, b) => a + b, 0)).toBe(1189);
    expect(chapterExists(31, 1)).toBe(true); // Obadiah 1
    expect(chapterExists(31, 2)).toBe(false);
    expect(chapterExists(19, 150)).toBe(true);
    expect(chapterExists(19, 151)).toBe(false);
    expect(chapterExists(0, 1)).toBe(false);
    expect(chapterExists(45, 0)).toBe(false);
  });

  it('drops a chapter the book does not have, from the model and from the typed passages', () => {
    const a = parseAnalysis(JSON.stringify({ mainTheme: 'x', biblePassages: [{ book: 'Obadiah', chapter: 50 }, { book: 'Jude', chapter: 12 }, { book: 'Obadiah', chapter: 1 }] }));
    expect(a.passages.map(p => passageLabel(p))).toEqual(['Obadiah 1']);
    const p = parseAnalysisRequest({ rows: [{ en: 'x' }], plannedPassages: [{ bookNumber: 31, chapter: 50 }, { bookNumber: 31, chapter: 1 }] })!;
    expect(p.analysis.plannedPassages).toEqual([{ bookNumber: 31, chapter: 1, verseStart: null, verseEnd: null }]);
  });

  it('lets the main text win when the model lists the same passage as quoted first', () => {
    const a = parseAnalysis(JSON.stringify({ mainTheme: 'x', biblePassages: [
      { book: 'Romans', chapter: 8, verseStart: 1, verseEnd: 11, role: 'quoted' },
      { book: 'Romans', chapter: 8, verseStart: 1, verseEnd: 11, role: 'main' },
    ] }));
    expect(a.passages).toHaveLength(1);
    expect(a.passages[0].role).toBe('main');
  });

  it('writes the whole analysis in one transaction: a failing step leaves the old record', async () => {
    const db = openStatsDb(':memory:');
    const meta = { serviceDate: '2026-12-06', title: 'First', passages: '', recordingSeconds: null, provider: 'claude', model: '' };
    model.replies = ['{"start":1,"end":2,"confidence":"high"}', '{"mainTheme":"grace","topics":["a"],"biblePassages":[{"book":"John","chapter":1,"role":"main"}]}'];
    const good = await analyseService({ rows: rows().slice(0, 2), activity: [], recordingSeconds: null, typedPreacher: '' }, opts);
    saveAnalysis('svc', good, meta, db);

    const broken = { ...good, analysis: { ...good.analysis, mainTheme: 'changed', topics: ['b'] }, passages: [{ ...good.passages[0], bookNumber: null as unknown as number }] };
    expect(() => saveAnalysis('svc', broken, { ...meta, title: 'Second' }, db)).toThrow();
    const after = statsFor('svc', db);
    expect(after.service).toMatchObject({ title: 'First', mainTheme: 'grace' });
    expect(after.tags.map(t => t.value)).toContain('a');
    expect(after.passages.map(p => p.label)).toEqual(['John 1']);
    db.close();
  });

  it('labels a chapter, a verse and a range', () => {
    expect(passageLabel({ bookNumber: 45, chapter: 8, verseStart: null, verseEnd: null })).toBe('Romans 8');
    expect(passageLabel({ bookNumber: 45, chapter: 8, verseStart: 28, verseEnd: null })).toBe('Romans 8:28');
    expect(passageLabel({ bookNumber: 45, chapter: 8, verseStart: 1, verseEnd: 11 })).toBe('Romans 8:1-11');
  });

  it('keeps real books with a chapter, drops the rest and repairs odd verses', () => {
    const a = parseAnalysis(JSON.stringify({ mainTheme: 'x', biblePassages: [
      { book: 'Romans', chapter: 8, verseStart: 1, verseEnd: 11, role: 'main' },
      { book: 'romans', chapter: '8', verseStart: 1, verseEnd: 11, role: 'quoted' }, // same passage again
      { book: 'John', chapter: 3, verseStart: 16, verseEnd: 2 }, // end before start: end dropped
      { book: 'Nowhere', chapter: 1 },
      { book: 'Psalms', chapter: 999 },
      { book: 'Acts' },
    ] }));
    expect(a.passages.map(p => `${passageLabel(p)}|${p.role}`)).toEqual(['Romans 8:1-11|main', 'John 3:16|quoted']);
    expect(a.bibleBooks).toEqual(['romans', 'john']);
  });

  it('stores the planned and the preached passages, chapter included, and replaces them on a re-run', async () => {
    const db = openStatsDb(':memory:');
    const meta = { serviceDate: '2026-12-06', title: 'T', passages: 'Romeinen 8:1-11', recordingSeconds: null, provider: 'claude', model: '' };
    model.replies = ['{"start":1,"end":2,"confidence":"high"}', '{"mainTheme":"grace","biblePassages":[{"book":"Romans","chapter":8,"verseStart":1,"verseEnd":11,"role":"main"},{"book":"Genesis","chapter":3,"role":"quoted"}]}'];
    const planned = [{ bookNumber: 45, chapter: 8, verseStart: 1, verseEnd: 11 }];
    const result = await analyseService({ rows: rows().slice(0, 2), activity: [], recordingSeconds: null, typedPreacher: '', plannedPassages: planned }, opts);
    const stored = saveAnalysis('svc', result, meta, db);
    expect(stored.passages.map(p => `${p.source}:${p.label}`)).toEqual(['main:Romans 8:1-11', 'quoted:Genesis 3', 'planned:Romans 8:1-11']); // a planned passage is kept beside the preached one
    expect(stored.passages[0]).toMatchObject({ bookNumber: 45, book: 'romans', chapter: 8, verseStart: 1, verseEnd: 11 });
    expect(stored.passages[1]).toMatchObject({ book: 'genesis', chapter: 3, verseStart: null });

    model.replies = ['{"start":1,"end":2,"confidence":"high"}', '{"mainTheme":"x","biblePassages":[{"book":"John","chapter":1}]}'];
    const again = saveAnalysis('svc', await analyseService({ rows: rows().slice(0, 2), activity: [], recordingSeconds: null, typedPreacher: '' }, opts), meta, db);
    expect(again.passages.map(p => p.label)).toEqual(['John 1']);
    db.close();
  });

  it('takes the typed passages from the page and refuses nonsense', () => {
    expect(plannedPassageRefs('Romeinen 8:1-11\nkletspraak\nJohannes 3')).toEqual([
      { bookNumber: 45, chapter: 8, verseStart: 1, verseEnd: 11 },
      { bookNumber: 43, chapter: 3, verseStart: null, verseEnd: null },
    ]);
    const p = parseAnalysisRequest({ rows: [{ en: 'x' }], plannedPassages: [
      { bookNumber: 45, chapter: 8, verseStart: 1, verseEnd: 11 }, { bookNumber: 99, chapter: 1 }, { bookNumber: 45, chapter: 0 }, { bookNumber: 45, chapter: 8, verseEnd: 5 }, 'x',
    ] })!;
    expect(p.analysis.plannedPassages).toEqual([
      { bookNumber: 45, chapter: 8, verseStart: 1, verseEnd: 11 },
      { bookNumber: 45, chapter: 8, verseStart: null, verseEnd: null },
    ]);
  });
});
