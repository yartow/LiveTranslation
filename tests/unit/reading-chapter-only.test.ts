import { describe, it, expect } from 'vitest';
import { pickReadingCandidate } from '../../client/src/lib/sermon/reading-candidate';
import { initState, segmentReducer, CHAPTER_GRACE_SEGMENTS, type SegmentStoreState } from '../../client/src/lib/sermon/segment-store';
import { parseSermonItems } from '../../server/lib/sermon-items';

const isaiah7 = { bookNumber: 23, chapter: 7, verse: 1, wholeChapter: true };

describe('a reference that names only the chapter', () => {
  const pick = (text: string, activeReading: SegmentStoreState['activeReading'] = null) =>
    pickReadingCandidate({ text, activeReading, usedPlanned: new Set() });

  it('starts a reading of the whole chapter', () => {
    const out = pick('Ik wil daar een klein stukje over lezen in Jesaja 7.');
    expect(out).toMatchObject({ readingCandidate: isaiah7, ownRef: true, referenceHint: 'Isaiah 7' });
  });

  it('does not restart the reading when that chapter is named again', () => {
    const out = pick('Dat staat in Jesaja 7.', { bookNumber: 23, chapter: 7, nextVerse: 12, matched: true, misses: 0 });
    expect(out.ownRef).toBe(false);
    expect(out.readingCandidate).toMatchObject({ chapter: 7, verse: 12 });
    // Not matching this sentence must not count against the reading.
    expect(out.aside).toBe(true);
    expect(out.named).toBeUndefined();
  });

  it('a chapter named in passing takes over only when the current reading ends', () => {
    const named = { bookNumber: 23, chapter: 7 };
    let state = segmentReducer(initState('s'), { type: 'SET_ACTIVE_READING', bookNumber: 58, chapter: 12, verse: 2, matched: true });
    state = segmentReducer(state, { type: 'NOTE_CHAPTER_NAMED', ...named });
    expect(state.activeReading).toMatchObject({ bookNumber: 58, chapter: 12, alsoNamed: named });
    // The next verse of the current reading keeps the named chapter in mind.
    state = segmentReducer(state, { type: 'SET_ACTIVE_READING', bookNumber: 58, chapter: 12, verse: 3, matched: true });
    expect(state.activeReading?.alsoNamed).toEqual(named);
    state = segmentReducer(state, { type: 'NOTE_READING_MISS' });
    expect(state.activeReading).toEqual({ ...named, nextVerse: 1, matched: false, misses: 0, wholeChapter: true });
  });

  it.each([
    'Johannes, een van de twaalf, was erbij.',
    'Lukas, twee van de vrouwen gingen mee.',
  ])('does not read prose as a chapter: %s', (text) => {
    expect(pick(text).readingCandidate).toBeUndefined();
  });

  it.each([
    ['We lezen Johannes hoofdstuk een.', 1],
    ['We lezen Jesaja zeven.', 7],
    ['Psalm één zingen we.', 1],
  ])('still reads a spoken chapter: %s', (text, chapter) => {
    expect(pick(text).readingCandidate).toMatchObject({ chapter, wholeChapter: true });
  });

  it('survives skipped verses and commentary, even after a match', () => {
    let state = segmentReducer(initState('s'), { type: 'SET_ACTIVE_READING', ...isaiah7, matched: true });
    for (let i = 1; i < CHAPTER_GRACE_SEGMENTS; i++) state = segmentReducer(state, { type: 'NOTE_READING_MISS' });
    expect(state.activeReading).not.toBeNull();
    expect(segmentReducer(state, { type: 'NOTE_READING_MISS' }).activeReading).toBeNull();
  });

  it('keeps the flag through request validation', () => {
    const parsed = parseSermonItems([{ id: 'a', text: 'x', readingCandidate: isaiah7 }]);
    expect(parsed?.items[0].readingCandidate).toEqual(isaiah7);
  });
});
