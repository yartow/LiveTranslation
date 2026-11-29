import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { selectRange, type SegmentAction, type SegmentStoreState } from '@/lib/sermon/segment-store';

/** How long "Deleted … Undo" stays on screen. */
const UNDO_OFFER_MS = 20_000;

/**
 * Deleting rows in the sermon grid: the × on one row, or ticked rows (Shift+click for a range) at once,
 * with one level of undo (kept in the store, see DELETE_SEGMENTS). Selection is view state only.
 * The returned row callbacks are stable, so ticking one row does not re-render the others.
 */
export function useRowDelete(
  state: SegmentStoreState,
  dispatch: React.Dispatch<SegmentAction>,
  activeSegmentIdRef: React.MutableRefObject<string | null>,
  containerRef: React.RefObject<HTMLElement>,
) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set<string>());
  const anchorRef = useRef<string | null>(null);
  /** Set just before an undo, so the grid does not treat the returning rows as new ones. */
  const restoredRef = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  // Only rows that still exist count (a row can vanish under the selection, e.g. a song replacing its pending row).
  const selected = useMemo(() => new Set(Array.from(ticked).filter(id => state.byId[id])), [ticked, state.byId]);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const toggleSelect = useCallback((id: string, range: boolean) => {
    const from = anchorRef.current;
    anchorRef.current = id;
    setTicked(prev => {
      const next = new Set(prev);
      const select = !prev.has(id);
      const ids = range && from ? selectRange(stateRef.current, from, id) : [id];
      for (const each of ids) { if (select) next.add(each); else next.delete(each); }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setTicked(new Set<string>()), []);

  const deleteRows = useCallback((ids: string[]) => {
    if (!ids.length) return;
    // Commit what is still in the focused cell's debounce window, so Undo brings back the latest words.
    const focused = document.activeElement;
    if (focused instanceof HTMLTextAreaElement && containerRef.current?.contains(focused) && ids.includes(focused.dataset.segmentId ?? '')) focused.blur();
    if (activeSegmentIdRef.current && ids.includes(activeSegmentIdRef.current)) activeSegmentIdRef.current = null;
    dispatch({ type: 'DELETE_SEGMENTS', ids });
  }, [dispatch, activeSegmentIdRef, containerRef]);

  const deleteRow = useCallback((id: string) => deleteRows([id]), [deleteRows]);
  const deleteSelected = useCallback(() => {
    deleteRows(Array.from(selectedRef.current));
    clearSelection();
  }, [deleteRows, clearSelection]);

  const undoDelete = useCallback(() => {
    restoredRef.current = true;
    dispatch({ type: 'UNDO_DELETE' });
  }, [dispatch]);
  const dismissUndo = useCallback(() => dispatch({ type: 'FORGET_DELETED' }), [dispatch]);

  // A one-off timeout, restarted by each new deletion.
  useEffect(() => {
    if (!state.lastDeleted) return;
    const timer = setTimeout(dismissUndo, UNDO_OFFER_MS);
    return () => clearTimeout(timer);
  }, [state.lastDeleted, dismissUndo]);

  return { selected, toggleSelect, clearSelection, deleteRow, deleteSelected, undoDelete, dismissUndo, restoredRef };
}
