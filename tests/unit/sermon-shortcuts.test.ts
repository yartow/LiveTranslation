import { describe, it, expect } from 'vitest';
import {
  ACTION_CHORD_CODES, actionChordFor, isShortcutsChord, isTypingTarget, type ActionChordId, type KeyChord,
} from '../../client/src/lib/sermon/hotkeys';
import { shortcutList, shortcutHint } from '../../client/src/lib/sermon/shortcuts';

const chord = (over: Partial<KeyChord>): KeyChord => ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, code: '', key: '', ...over });

describe('action chords (Ctrl+Alt+letter)', () => {
  const ids = Object.keys(ACTION_CHORD_CODES) as ActionChordId[];

  it('maps each letter to its action, matched on code (Alt changes key on macOS)', () => {
    for (const id of ids) {
      expect(actionChordFor(chord({ ctrlKey: true, altKey: true, code: ACTION_CHORD_CODES[id], key: '˜' }))).toBe(id);
    }
  });

  it('needs Ctrl and Alt, and nothing else', () => {
    const code = ACTION_CHORD_CODES.addRow;
    expect(actionChordFor(chord({ ctrlKey: true, code }))).toBeNull();
    expect(actionChordFor(chord({ altKey: true, code }))).toBeNull();
    expect(actionChordFor(chord({ ctrlKey: true, altKey: true, shiftKey: true, code }))).toBeNull();
    expect(actionChordFor(chord({ ctrlKey: true, altKey: true, metaKey: true, code }))).toBeNull();
    expect(actionChordFor(chord({ ctrlKey: true, altKey: true, code, isComposing: true }))).toBeNull();
    expect(actionChordFor(chord({ ctrlKey: true, altKey: true, code: 'KeyZ' }))).toBeNull();
  });

  it('also follows the live text on Cmd+Option+F, and lists that on a Mac only', () => {
    expect(actionChordFor(chord({ metaKey: true, altKey: true, code: 'KeyF' }))).toBe('followLive');
    expect(actionChordFor(chord({ metaKey: true, code: 'KeyF' }))).toBeNull();
    expect(actionChordFor(chord({ metaKey: true, altKey: true, code: 'KeyN' }))).toBeNull();
    expect(shortcutList(true).find(e => e.id === 'followLive')?.keys).toContain('⌘⌥F');
    expect(shortcutList(false).find(e => e.id === 'followLive')?.keys).toEqual(['Ctrl+Alt+F']);
  });

  it('uses a different letter for every action', () => {
    expect(new Set(Object.values(ACTION_CHORD_CODES)).size).toBe(ids.length);
  });
});

describe('"?" opens the shortcut list', () => {
  it('matches a bare ?', () => {
    expect(isShortcutsChord(chord({ shiftKey: true, key: '?', code: 'Slash' }))).toBe(true);
    expect(isShortcutsChord(chord({ ctrlKey: true, key: '?' }))).toBe(false);
    expect(isShortcutsChord(chord({ key: '/' }))).toBe(false);
    expect(isShortcutsChord(chord({ key: '?', isComposing: true }))).toBe(false);
  });
  it('is ignored while typing in a text field', () => {
    expect(isTypingTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTypingTarget({ tagName: 'input' })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('shortcut list', () => {
  it('has an entry, with its chord, for every action chord', () => {
    for (const mac of [true, false]) {
      const list = shortcutList(mac);
      for (const id of Object.keys(ACTION_CHORD_CODES) as ActionChordId[]) {
        const entry = list.find(e => e.id === id);
        expect(entry, id).toBeDefined();
        expect(entry!.keys[0]).toBe(`Ctrl+Alt+${ACTION_CHORD_CODES[id].replace('Key', '')}`);
      }
    }
  });
  it('shows ⌘ on a Mac and Ctrl elsewhere for Refresh, and has unique ids', () => {
    expect(shortcutHint('refreshAll', true)).toBe('⌘⇧⏎');
    expect(shortcutHint('refreshAll', false)).toBe('Ctrl+Shift+Enter');
    const ids = shortcutList(true).map(e => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(shortcutHint('nope', true)).toBe('');
  });
});
