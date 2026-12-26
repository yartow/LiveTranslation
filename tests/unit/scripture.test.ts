import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'path';
import { mkdtempSync, rmSync, copyFileSync, writeFileSync } from 'fs';
import { gzipSync } from 'zlib';
import { tmpdir } from 'os';
import { adjudicateScripture, VERBATIM_THRESHOLD, PARAPHRASE_THRESHOLD } from '../../server/lib/scripture.js';
import { _resetBibleStoreForTests } from '../../server/lib/bible-store.js';
import { _resetBibleBooksForTests } from '../../server/lib/bible-books.js';

const BIBLE_FIXTURES = join(__dirname, '..', 'fixtures', 'bible');
const JOHN_3_16 = 'Want alzo lief heeft God de wereld gehad, dat Hij Zijn eniggeboren Zoon gegeven heeft, opdat een iegelijk die in Hem gelooft, niet verderve, maar het eeuwige leven hebbe.';

describe('adjudicateScripture', () => {
  let esvCacheDir: string;
  let kjvOnlyDir: string;
  /** Simulates a deploy where the ESV/LSB XML was never built (only SV + KJV in BIBLE_DIR). */
  const useKjvOnlyData = () => {
    process.env.BIBLE_DIR = kjvOnlyDir;
    _resetBibleStoreForTests();
    _resetBibleBooksForTests();
  };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.BIBLE_DIR = BIBLE_FIXTURES;
    esvCacheDir = mkdtempSync(join(tmpdir(), 'esv-cache-test-'));
    process.env.ESV_CACHE_DIR = esvCacheDir;
    kjvOnlyDir = mkdtempSync(join(tmpdir(), 'bible-kjv-only-'));
    for (const f of ['books.json', 'sv-nl.json.gz', 'kjv-en.json.gz']) copyFileSync(join(BIBLE_FIXTURES, f), join(kjvOnlyDir, f));
    delete process.env.ESV_API_KEY;
    _resetBibleStoreForTests();
    _resetBibleBooksForTests();
  });
  afterEach(() => {
    delete process.env.BIBLE_DIR;
    delete process.env.ESV_CACHE_DIR;
    delete process.env.ESV_API_KEY;
    global.fetch = originalFetch;
    rmSync(esvCacheDir, { recursive: true, force: true });
    rmSync(kjvOnlyDir, { recursive: true, force: true });
    _resetBibleStoreForTests();
    _resetBibleBooksForTests();
  });

  it('is verbatim for an exact reading, falling back to bundled KJV with no ESV key configured', async () => {
    useKjvOnlyData();
    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 16 });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') {
      expect(verdict.version).toBe('KJV');
      expect(verdict.text).toContain('For God so loved the world');
      expect(verdict.reference).toBe('John 3:16');
      expect(verdict.verseEnd).toBe(16);
    }
  });

  // The preacher reads from a modern Dutch Bible, not the 1637 text the bundled
  // anchor carries: an extra anchor built into BIBLE_DIR (hsv-nl.json.gz) must
  // be enough to recognise the reading.
  it('recognises a reading worded like a modern Dutch Bible once its text is built as an extra anchor', async () => {
    const modern = 'Want God had de wereld zo lief, dat Hij Zijn eniggeboren Zoon heeft gegeven, opdat ieder die in Hem gelooft niet verloren gaat, maar eeuwig leven heeft.';

    useKjvOnlyData();
    expect((await adjudicateScripture(modern, { bookNumber: 43, chapter: 3, verse: 16 })).kind).toBe('ended');

    writeFileSync(join(kjvOnlyDir, 'hsv-nl.json.gz'), gzipSync(JSON.stringify({ '43:3:16': modern })));
    _resetBibleStoreForTests();
    const verdict = await adjudicateScripture(modern, { bookNumber: 43, chapter: 3, verse: 16 }, { bibleVersion: 'KJV' });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') expect(verdict.text).toContain('For God so loved the world');
  });

  // The candidate is "the verse after the last match"; a paraphrase doesn't
  // advance it, so the reading may be a verse or two further on by now.
  it('finds a reading that started up to two verses after the candidate, and reports where', async () => {
    useKjvOnlyData();
    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 14 });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') {
      expect(verdict.verseStart).toBe(16);
      expect(verdict.verseEnd).toBe(16);
      expect(verdict.reference).toBe('John 3:16');
    }
    // ...but not further than that.
    expect((await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 12 })).kind).toBe('ended');
  });

  it('prefers ESV when a key is configured and the API succeeds (AC11)', async () => {
    useKjvOnlyData();
    process.env.ESV_API_KEY = 'test-key';
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ passages: ['For God so loved the world (ESV wording)...'] }),
    }) as unknown as typeof fetch;

    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 16 });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') {
      expect(verdict.version).toBe('ESV');
      expect(verdict.text).toBe('For God so loved the world (ESV wording)...');
    }
  });

  it('falls back to KJV when the ESV API fails, without failing the call (AC11 resilience)', async () => {
    useKjvOnlyData();
    process.env.ESV_API_KEY = 'test-key';
    global.fetch = vi.fn().mockRejectedValue(new Error('network down')) as unknown as typeof fetch;

    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 16 });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') {
      expect(verdict.version).toBe('KJV');
      expect(verdict.text).toContain('For God so loved the world');
    }
  });

  // The ESV/LSB fixtures are synthetic ("[ESV-fixture] ..."), not the real copyrighted text.
  it('serves the chosen version from local text with no API call or key (ESV)', async () => {
    global.fetch = vi.fn() as unknown as typeof fetch;
    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 16 }, { bibleVersion: 'ESV' });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') {
      expect(verdict.version).toBe('ESV');
      expect(verdict.text).toContain('[ESV-fixture]');
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('serves LSB when LSB is chosen', async () => {
    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 16 }, { bibleVersion: 'LSB' });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') {
      expect(verdict.version).toBe('LSB');
      expect(verdict.text).toContain('[LSB-fixture]');
    }
  });

  it('uses KJV for a version with no local text (NASB)', async () => {
    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 16 }, { bibleVersion: 'NASB' });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') {
      expect(verdict.version).toBe('KJV');
      expect(verdict.text).not.toContain('fixture');
    }
  });

  it('gives paraphrase guidance in the chosen version', async () => {
    const paraphrase = 'Want alzo lief heeft God de wereld gehad dat Hij zijn Zoon gaf zodat iedereen die gelooft niet verloren gaat';
    const verdict = await adjudicateScripture(paraphrase, { bookNumber: 43, chapter: 3, verse: 16 }, { bibleVersion: 'LSB' });
    expect(verdict.kind).toBe('paraphrase');
    if (verdict.kind === 'paraphrase') {
      expect(verdict.version).toBe('LSB');
      expect(verdict.guidance).toContain('[LSB-fixture]');
    }
  });

  it('maps a Psalm reading onto English numbering past the Dutch title verses', async () => {
    // Statenvertaling Ps 51:3 is English Ps 51:1 (verses 1-2 are the title).
    const ps51v3 = 'Wees mij genadig, o God! naar Uw goedertierenheid; delg mijn overtredingen uit, naar de grootheid Uwer ontfermingen.';
    const verdict = await adjudicateScripture(ps51v3, { bookNumber: 19, chapter: 51, verse: 3 }, { bibleVersion: 'KJV' });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') {
      expect(verdict.text).toContain('Have mercy upon me, O God');
      expect(verdict.reference).toBe('Psalms 51:1');
      expect(verdict.verseEnd).toBe(3); // stays Dutch-numbered so the client continues at SV verse 4
    }
  });

  it('extends the verse window when the preacher reads on into the next verse(s)', async () => {
    const johnThreeSixteenToEighteen = JOHN_3_16 +
      ' Want God heeft Zijn Zoon niet gezonden in de wereld, opdat Hij de wereld veroordelen zou, maar opdat de wereld door Hem zou behouden worden.';
    const verdict = await adjudicateScripture(johnThreeSixteenToEighteen, { bookNumber: 43, chapter: 3, verse: 16 });
    expect(verdict.kind).toBe('verbatim');
    if (verdict.kind === 'verbatim') expect(verdict.verseEnd).toBe(17);
  });

  it('is a paraphrase (not verbatim) when the preacher summarizes the verse in his own words (AC12)', async () => {
    const paraphrase = 'Want alzo lief heeft God de wereld gehad dat Hij zijn Zoon gaf zodat iedereen die gelooft niet verloren gaat';
    const verdict = await adjudicateScripture(paraphrase, { bookNumber: 43, chapter: 3, verse: 16 }, { bibleVersion: 'KJV' });
    expect(verdict.kind).toBe('paraphrase');
    if (verdict.kind === 'paraphrase') {
      expect(verdict.guidance).toContain('For God so loved the world');
      expect(verdict.version).toBe('KJV');
    }
  });

  it('is ended for text with no meaningful relation to the anchor verse (the reading is over)', async () => {
    const explanation = 'En dit is precies waarom wij vanavond hier bijeen zijn gekomen, broeders en zusters';
    const verdict = await adjudicateScripture(explanation, { bookNumber: 43, chapter: 3, verse: 16 });
    expect(verdict.kind).toBe('ended');
  });

  it('is ended when the candidate book number does not exist', async () => {
    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 999, chapter: 3, verse: 16 });
    expect(verdict.kind).toBe('ended');
  });

  it('is ended (never throws) when bible data has not been built', async () => {
    process.env.BIBLE_DIR = '/nonexistent/dir';
    _resetBibleStoreForTests();
    _resetBibleBooksForTests();
    const verdict = await adjudicateScripture(JOHN_3_16, { bookNumber: 43, chapter: 3, verse: 16 });
    expect(verdict.kind).toBe('ended');
  });

  describe('a verse read in parts', () => {
    const at = { bookNumber: 43, chapter: 3, verse: 16 };
    const words = JOHN_3_16.split(' ');
    const kindOf = async (spoken: string) => (await adjudicateScripture(spoken, at, { bibleVersion: 'KJV' })).kind;

    it('shows the exact verse only when the whole of it was said', async () => {
      useKjvOnlyData();
      // Each of these scored as word-for-word before: close enough to the verse, but not all of it.
      expect(await kindOf(words.slice(0, 20).join(' '))).toBe('paraphrase');
      expect(await kindOf(words.slice(8).join(' '))).toBe('paraphrase');
      expect(await kindOf(words.slice(0, -2).join(' '))).toBe('verbatim');
      expect(await kindOf(`Johannes 3 vers 16: ${JOHN_3_16}`)).toBe('verbatim');
    });

    it('keeps the reading going on a short last piece', async () => {
      useKjvOnlyData();
      const verdict = await adjudicateScripture('maar het eeuwige leven hebbe', at, { bibleVersion: 'KJV' });
      expect(verdict.kind).toBe('paraphrase');
      if (verdict.kind === 'paraphrase') expect(verdict.verseStart).toBe(16);
    });

    it('does not show two verses for one and a half', async () => {
      useKjvOnlyData();
      const nextHalf = 'Want God heeft Zijn Zoon niet gezonden in de wereld, opdat Hij de wereld veroordelen zou';
      expect(await kindOf(`${JOHN_3_16} ${nextHalf}`)).toBe('paraphrase');
    });
  });

  it('thresholds are ordered sensibly', () => {
    expect(VERBATIM_THRESHOLD).toBeGreaterThan(PARAPHRASE_THRESHOLD);
  });
});

describe('adjudicateScripture with a second chapter named during a reading', () => {
  beforeEach(() => {
    process.env.BIBLE_DIR = BIBLE_FIXTURES;
    _resetBibleStoreForTests();
    _resetBibleBooksForTests();
  });
  afterEach(() => {
    delete process.env.BIBLE_DIR;
    _resetBibleStoreForTests();
    _resetBibleBooksForTests();
  });

  // The fixture holds John 3:16-18 and Psalm 51:1-4, so the reading under way is in John and the chapter named is the psalm.
  const inJohn = { bookNumber: 43, chapter: 3, verse: 17 };
  const psalm = { bookNumber: 19, chapter: 51 };
  const PSALM_51_3 = 'Wees mij genadig, o God! naar Uw goedertierenheid; delg mijn overtreding uit, naar de grootheid Uwer barmhartigheden.';

  it('moves to it on a word-for-word verse', async () => {
    const verdict = await adjudicateScripture(PSALM_51_3, { ...inJohn, orChapter: psalm }, { preferEsv: false });
    expect(verdict).toMatchObject({ kind: 'verbatim', verseStart: 3, switchedTo: psalm });
  });

  it('leaves the reading alone when the sentence matches neither', async () => {
    const verdict = await adjudicateScripture('Dat lezen we ook elders trouwens.', { ...inJohn, orChapter: psalm }, { preferEsv: false });
    expect(verdict.kind).toBe('ended');
  });
});
