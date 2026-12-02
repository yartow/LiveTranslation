import { useEffect } from 'react';
import { actionChordFor, isShortcutsChord, isTypingTarget, type ActionChordId, type KeyChord } from '@/lib/sermon/hotkeys';

interface ActionHotkeyHandlers {
  /** One handler per Ctrl+Alt+<letter> chord. */
  actions: Record<ActionChordId, () => void>;
  onShowShortcuts: () => void;
}

/**
 * Ctrl+Alt+N/L/T/B/S/P (add row, add lyrics, the four switches) and "?" (the shortcut list). Capture phase on
 * window like useLayoutHotkeys, so the action chords work while a cell has focus; "?" only fires when focus is
 * not in a text field (there it is just a character). Ignored while a dialog is open.
 */
export function useActionHotkeys({ actions, onShowShortcuts }: ActionHotkeyHandlers) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      const chord: KeyChord = {
        metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey,
        code: e.code, key: e.key, isComposing: e.isComposing,
      };
      const action = actionChordFor(chord);
      if (action) {
        e.preventDefault(); e.stopPropagation();
        actions[action]();
        return;
      }
      if (isShortcutsChord(chord) && !isTypingTarget(document.activeElement as HTMLElement | null)) {
        e.preventDefault(); e.stopPropagation();
        onShowShortcuts();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [actions, onShowShortcuts]);
}
