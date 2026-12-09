import { describe, it, expect } from 'vitest';
import { findMatches } from '../../client/src/lib/sermon/search';
import { isSearchChord } from '../../client/src/lib/sermon/hotkeys';

const rows = [
  { id: 'a', sourceText: 'Genade zij u', translatedText: 'Grace be to you' },
  { id: 'b', sourceText: 'en vrede', translatedText: 'and peace, and GRACE' },
];

describe('findMatches', () => {
  it('ignores case and lists cells top to bottom', () => {
    expect(findMatches(rows, 'grace')).toEqual([{ id: 'a', cell: 'target' }, { id: 'b', cell: 'target' }]);
    expect(findMatches(rows, 'GENADE')).toEqual([{ id: 'a', cell: 'source' }]);
  });
  it('finds nothing for a blank query, and skips a hidden column', () => {
    expect(findMatches(rows, '  ')).toEqual([]);
    expect(findMatches(rows, 'grace', 'target')).toEqual([]);
  });
});

describe('search chord', () => {
  const key = (over: object) => ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, code: 'KeyF', ...over });
  it('is Cmd+F on a Mac (Ctrl+F moves the cursor there) and Ctrl+F elsewhere', () => {
    expect(isSearchChord(key({ metaKey: true }), true)).toBe(true);
    expect(isSearchChord(key({ ctrlKey: true }), true)).toBe(false);
    expect(isSearchChord(key({ ctrlKey: true }), false)).toBe(true);
  });
  it('leaves Cmd+Option+F to "follow"', () => {
    expect(isSearchChord(key({ metaKey: true, altKey: true }), true)).toBe(false);
  });
});
