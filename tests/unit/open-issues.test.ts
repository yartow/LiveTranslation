// Fixes for the December audit's open findings that are pure logic.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildCheckIndex, checkGlossaryAdherence } from '../../server/lib/glossary-check.js';
import { describeProviderError } from '../../server/lib/llm/provider-error.js';
import { mightBeSongLink, lyricsRows, type SongLyrics } from '../../client/src/lib/sermon/lyrics.js';
import {
  initState, segmentReducer, selectDirtyIds, selectPublishableLines, hasNoSource, type SegmentStoreState,
} from '../../client/src/lib/sermon/segment-store.js';
import { translateRecognizedText } from '../../client/src/lib/translate-text.js';
import { announcedKeys } from '../../client/src/lib/sermon/service-context.js';

describe('LSB "Yahweh" satisfies a glossary "Lord"', () => {
  const index = buildCheckIndex([
    { nl: 'here', en: 'Lord', category: 'Theologisch', note: '' },
    { nl: 'Heiland', en: 'Savior', category: 'Theologisch', note: '' },
  ], new Set());

  it('only when the Bible version asks for that name', () => {
    expect(checkGlossaryAdherence('Looft de Here', 'Praise Yahweh', index, undefined, true)).toEqual([]);
    expect(checkGlossaryAdherence('Looft de Here', 'Praise Yahweh', index)).toHaveLength(1);
  });

  it('not for other terms', () => {
    expect(checkGlossaryAdherence('Onze Heiland', 'Our Yahweh', index, undefined, true)).toHaveLength(1);
  });
});

describe('provider errors', () => {
  it('names a time limit of our own, which the SDK reports as a plain Error', () => {
    expect(describeProviderError(new Error('Request was aborted.'), 'openai').message).toBe('OpenAI: no answer in time');
  });

  it('says a key is missing', () => {
    expect(describeProviderError(new Error('Missing credentials. Please pass an `apiKey`'), 'openai').kind).toBe('auth');
  });
});

function withPendingLyrics(): SegmentStoreState {
  let state = initState('s');
  state = segmentReducer(state, {
    type: 'APPEND_SEGMENT', id: 'l', sourceText: '', now: 1, lyrics: { part: 'pending' },
  } as Parameters<typeof segmentReducer>[1]);
  return state;
}

describe('lyrics typed by hand into a song row', () => {
  it('tells a link (also half typed) from words', () => {
    for (const link of ['h', 'http', 'https://allsongs.pages.dev/#abc', '15017-1', 'allsongs.pages.dev/#abc']) {
      expect(mightBeSongLink(link), link).toBe(true);
    }
    for (const words of ['Amazing grace', 'Heer, U bent', 'Halleluja', 'O hoofd\nbedekt']) {
      expect(mightBeSongLink(words), words).toBe(false);
    }
  });

  it('English reaches the phones, the link never does', () => {
    const type = (text: string) => segmentReducer(withPendingLyrics(), { type: 'SET_TARGET_MANUAL', id: 'l', translatedText: text, now: 2 });
    expect(selectPublishableLines(type('Amazing grace')).map(l => l.text)).toEqual(['Amazing grace']);
    expect(selectPublishableLines(type('https://allsongs.pages.dev/#abc'))).toEqual([]);
  });

  it('Dutch is translated, the link is not', () => {
    const type = (text: string) => segmentReducer(withPendingLyrics(), { type: 'EDIT_SOURCE', id: 'l', sourceText: text, now: 2 });
    expect(hasNoSource(type('Heer, U bent goed').byId.l)).toBe(false);
    expect(selectDirtyIds(type('Heer, U bent goed'))).toEqual(['l']);
    expect(hasNoSource(type('15017-1').byId.l)).toBe(true);
  });

  it('a song link still builds the song rows', () => {
    const song: SongLyrics = { id: 'x', song_id: '1-1', title: 'T', language: 'en', alternates: [], sections: [] };
    expect(lyricsRows(song, undefined, 'target').rows).toHaveLength(1);
  });
});

describe('asking for a new translation of a hand-written row', () => {
  it('keeps the text on screen until the answer arrives', () => {
    let state = segmentReducer(initState('s'), { type: 'APPEND_SEGMENT', id: 'a', sourceText: 'Goedemorgen', now: 1 } as Parameters<typeof segmentReducer>[1]);
    state = segmentReducer(state, { type: 'SET_TARGET_MANUAL', id: 'a', translatedText: 'Morning all', now: 2 });
    state = segmentReducer(state, { type: 'RELEASE_TARGET', id: 'a' });
    expect(state.byId.a).toMatchObject({ manualOverride: false, translatedText: 'Morning all', status: 'EDITED' });
    expect(selectDirtyIds(state)).toEqual(['a']);
  });
});

describe('a planned passage announced by its chapter', () => {
  const planned = [{ bookNumber: 45, chapter: 8, verse: 5 }, { bookNumber: 45, chapter: 9, verse: 1 }];

  it('is ticked off', () => {
    expect(announcedKeys({ bookNumber: 45, chapter: 8, verse: 1, wholeChapter: true }, planned)).toContain('45:8:5');
  });

  it('is not when another verse of the chapter was named', () => {
    expect(announcedKeys({ bookNumber: 45, chapter: 8, verse: 28 }, planned)).toEqual(['45:8:28']);
  });
});

describe('Live mode, browser speech and local Whisper', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a failed translation is reported as such and keeps the words', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const events = { onTranslation: vi.fn(), onError: vi.fn(), onTranslationError: vi.fn() };
    await translateRecognizedText('hallo', 1, {
      targetLanguage: 'en', detectSpeakers: false, translationProvider: 'openai',
      openaiApiKey: '', anthropicApiKey: '', glossary: '', sermonContext: '',
    }, events);
    expect(events.onTranslation).toHaveBeenCalledWith('hallo', '', 1);
    expect(events.onTranslationError).toHaveBeenCalledTimes(1);
    expect(events.onError).not.toHaveBeenCalled();
  });
});
