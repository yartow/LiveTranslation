// The one list of sermon-mode keyboard shortcuts: what the "?" dialog shows and what the button tooltips quote.
// The chords themselves are decided by the predicates in hotkeys.ts — tests/unit/sermon-shortcuts.test.ts checks
// that every action chord has an entry here, so the list cannot silently fall behind the code.
import { ACTION_CHORD_CODES, type ActionChordId } from './hotkeys';

export interface ShortcutEntry {
  id: string;
  group: 'Recording & rows' | 'Switches' | 'Translating' | 'View' | 'Help';
  label: string;
  /** Alternative ways to press it, as shown to the person (already for this platform). */
  keys: string[];
}

const letter = (id: ActionChordId): string => ACTION_CHORD_CODES[id].replace('Key', '');

export function shortcutList(isMac: boolean): ShortcutEntry[] {
  const cmd = isMac ? '⌘' : 'Ctrl+';
  const shift = isMac ? '⇧' : 'Shift+';
  const enter = isMac ? '⏎' : 'Enter';
  const ctrlAlt = (id: ActionChordId) => `Ctrl+Alt+${letter(id)}`;
  return [
    { id: 'addRow', group: 'Recording & rows', label: 'Add a row (and type in its English box)', keys: [ctrlAlt('addRow')] },
    { id: 'addLyrics', group: 'Recording & rows', label: 'Add song lyrics (then paste an AllSongs link)', keys: [ctrlAlt('addLyrics')] },
    { id: 'togglePause', group: 'Recording & rows', label: 'Pause / resume the recording (while recording)', keys: [ctrlAlt('togglePause')] },
    { id: 'followLive', group: 'Recording & rows', label: 'Leave the cell, jump to the bottom and scroll along with new text again', keys: isMac ? [ctrlAlt('followLive'), '⌘⌥F'] : [ctrlAlt('followLive')] },
    { id: 'nextRow', group: 'Recording & rows', label: 'Save the cell and go to the same cell of the next row (in the last row: adds a row)', keys: [enter] },
    { id: 'newline', group: 'Recording & rows', label: 'New line inside a cell', keys: [`${shift}${enter}`] },

    { id: 'toggleAutoTranslate', group: 'Switches', label: 'Auto-translate on / off', keys: [ctrlAlt('toggleAutoTranslate')] },
    { id: 'toggleListeners', group: 'Switches', label: 'Sending to listeners on / off', keys: [ctrlAlt('toggleListeners')] },
    { id: 'toggleSaveRecording', group: 'Switches', label: 'Saving the recording on / off', keys: [ctrlAlt('toggleSaveRecording')] },

    { id: 'refreshAll', group: 'Translating', label: 'Translate all changed rows (Refresh)', keys: [`${cmd}${shift}${enter}`] },
    { id: 'refreshOne', group: 'Translating', label: 'Translate only the row you are in', keys: [`${cmd}${enter}`] },

    { id: 'search', group: 'View', label: 'Search for a word (Enter = next, Shift+Enter = previous, Esc = close)', keys: [`${cmd}F`] },
    { id: 'textBigger', group: 'View', label: 'Bigger text', keys: ['Ctrl+='] },
    { id: 'textSmaller', group: 'View', label: 'Smaller text', keys: ['Ctrl+-'] },
    { id: 'hideSource', group: 'View', label: 'Hide / show the Dutch column', keys: ['Ctrl+1', 'Ctrl+Alt+1'] },
    { id: 'hideTarget', group: 'View', label: 'Hide / show the English column', keys: ['Ctrl+2', 'Ctrl+Alt+2'] },
    { id: 'collapseHeader', group: 'View', label: 'Collapse / expand the top bars', keys: ['Ctrl+3', 'Ctrl+Alt+3'] },

    { id: 'shortcuts', group: 'Help', label: 'Show this list (when not typing in a cell)', keys: ['?'] },
  ];
}

/** The chord of one entry for a tooltip, e.g. "Ctrl+Alt+N"; '' when unknown. */
export function shortcutHint(id: string, isMac: boolean): string {
  return shortcutList(isMac).find(s => s.id === id)?.keys[0] ?? '';
}
