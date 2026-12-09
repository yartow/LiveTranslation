// Pure keyboard-chord predicates for sermon mode (plan §7). Kept dependency-
// and DOM-free (no `window`/`document` reference) so they're testable with
// plain object literals shaped like KeyboardEvent, and so the actual
// preventDefault/capture-phase wiring in SermonMode.tsx stays a thin shim
// around logic that's fully covered by tests/unit/sermon-hotkeys.test.ts.

export interface KeyChord {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  code: string;
  altKey?: boolean;
  /** KeyboardEvent.key. Soft keyboards (iOS, Android) send key 'Enter' with an empty `code`, so Enter is matched on either. */
  key?: string;
  /** KeyboardEvent.isComposing — an IME is mid-composition; never treat the key as a shortcut. */
  isComposing?: boolean;
}

const isEnterCode = (chord: KeyChord): boolean => chord.code === 'Enter' || chord.code === 'NumpadEnter' || chord.key === 'Enter';

/** Cmd/Ctrl+Shift+Enter — re-translate every dirty segment. */
export function isRefreshAllChord(chord: KeyChord): boolean {
  return (chord.metaKey || chord.ctrlKey) && chord.shiftKey && isEnterCode(chord);
}

/** Cmd/Ctrl+Enter (no Shift) — re-translate only the segment under the cursor. */
export function isRefreshOneChord(chord: KeyChord): boolean {
  return (chord.metaKey || chord.ctrlKey) && !chord.shiftKey && isEnterCode(chord);
}

/** Cmd+F on a Mac, Ctrl+F elsewhere — search the grid. */
export function isSearchChord(chord: KeyChord, isMac: boolean): boolean {
  const mod = isMac ? chord.metaKey && !chord.ctrlKey : chord.ctrlKey && !chord.metaKey;
  return !chord.isComposing && mod && !chord.shiftKey && !chord.altKey && chord.code === 'KeyF';
}

/** Plain Enter (no Shift/Cmd/Ctrl/Alt) in a segment cell — save it and move to the same cell in the next row. */
export function isNextRowChord(chord: KeyChord): boolean {
  return !chord.metaKey && !chord.ctrlKey && !chord.shiftKey && !chord.altKey && isEnterCode(chord);
}

// ── Layout chords (text size, hidden column, collapsed header) ──────────────────────────────────
// Ctrl, not Cmd, on macOS too: Chrome uses Cmd+1..8 for tabs and Cmd+= / Cmd+- for browser zoom.
// Ctrl+1..3 can be swallowed before the page sees it (macOS "Switch to Desktop N" when enabled,
// Chrome's tab switching on Windows/Linux), so Ctrl+Alt+1..3 works as well. Matched on `code` and
// `key` (Alt changes `key` on macOS, soft keyboards send an empty `code`).

const isDigitKey = (chord: KeyChord, n: 1 | 2 | 3): boolean =>
  chord.code === `Digit${n}` || chord.code === `Numpad${n}` || chord.key === String(n);

const isDigitChord = (chord: KeyChord, n: 1 | 2 | 3): boolean =>
  !chord.isComposing && chord.ctrlKey && !chord.metaKey && !chord.shiftKey && isDigitKey(chord, n);

/** Ctrl+1 / Ctrl+Alt+1 — hide or show the Dutch column. */
export function isToggleSourceChord(chord: KeyChord): boolean { return isDigitChord(chord, 1); }
/** Ctrl+2 / Ctrl+Alt+2 — hide or show the English column. */
export function isToggleTargetChord(chord: KeyChord): boolean { return isDigitChord(chord, 2); }
/** Ctrl+3 / Ctrl+Alt+3 — collapse or expand the header block. */
export function isToggleHeaderChord(chord: KeyChord): boolean { return isDigitChord(chord, 3); }

const isTextSizeChord = (chord: KeyChord, codes: string[], keys: string[]): boolean =>
  !chord.isComposing && chord.ctrlKey && !chord.metaKey && !chord.altKey
  && (codes.includes(chord.code) || (chord.key !== undefined && keys.includes(chord.key)));

/** Ctrl+= / Ctrl++ (Shift irrelevant) — bigger transcript/translation text. */
export function isTextBiggerChord(chord: KeyChord): boolean {
  return isTextSizeChord(chord, ['Equal', 'NumpadAdd'], ['=', '+']);
}
/** Ctrl+- — smaller transcript/translation text. */
export function isTextSmallerChord(chord: KeyChord): boolean {
  return isTextSizeChord(chord, ['Minus', 'NumpadSubtract'], ['-', '_']);
}

// ── Action chords (add row, lyrics, the four switches) and the shortcut list ────────────────────
// Ctrl+Alt+<letter>, matched on `code` (Alt changes `key` on macOS: Alt+N types "˜"). Ctrl+Alt rather than Cmd
// because Chrome owns most Cmd+letter chords, and rather than plain Ctrl because Ctrl+A/E/K/N/P are text-editing
// keys inside a macOS text field. Matched while a cell has focus, like the layout chords.

export type ActionChordId = 'addRow' | 'addLyrics' | 'toggleAutoTranslate' | 'toggleListeners' | 'toggleSaveRecording' | 'togglePause' | 'followLive';

/** The letter key (KeyboardEvent.code) of each Ctrl+Alt action chord. */
export const ACTION_CHORD_CODES: Record<ActionChordId, string> = {
  addRow: 'KeyN',
  addLyrics: 'KeyL',
  toggleAutoTranslate: 'KeyT',
  toggleListeners: 'KeyB',
  toggleSaveRecording: 'KeyS',
  togglePause: 'KeyP',
  followLive: 'KeyF',
};

/** Which action a Ctrl+Alt+<letter> chord is, or null. Shift/Cmd make it a different chord; IME composition never counts. */
export function actionChordFor(chord: KeyChord): ActionChordId | null {
  if (chord.isComposing || !chord.altKey || chord.shiftKey) return null;
  // Following the live text also answers to Cmd+Option+F on a Mac.
  if (chord.metaKey && !chord.ctrlKey && chord.code === ACTION_CHORD_CODES.followLive) return 'followLive';
  if (!chord.ctrlKey || chord.metaKey) return null;
  for (const [id, code] of Object.entries(ACTION_CHORD_CODES) as [ActionChordId, string][]) {
    if (chord.code === code) return id;
  }
  return null;
}

/** "?" (Shift+/ on most layouts) with no Ctrl/Cmd/Alt — opens the shortcut list. The caller must also check that no text field has focus. */
export function isShortcutsChord(chord: KeyChord): boolean {
  return !chord.isComposing && !chord.ctrlKey && !chord.metaKey && !chord.altKey && chord.key === '?';
}

/** Whether keyboard focus is somewhere the user types text, where "?" is a character and not a shortcut. */
export function isTypingTarget(el: { tagName?: string; isContentEditable?: boolean } | null | undefined): boolean {
  if (!el) return false;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}
