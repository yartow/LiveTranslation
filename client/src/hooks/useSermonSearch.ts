import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSearchChord } from '@/lib/sermon/hotkeys';
import { findMatches, type SearchMatch } from '@/lib/sermon/search';
import { selectOrdered, type SegmentStoreState } from '@/lib/sermon/segment-store';
import type { CollapsedColumn } from '@/lib/sermon/layout';
import { isMacPlatform } from '@/lib/platform';

const same = (a: SearchMatch, b: SearchMatch | null) => !!b && a.id === b.id && a.cell === b.cell;

/** Search in the sermon grid: Cmd/Ctrl+F opens it, a match is scrolled to the middle and outlined. */
export function useSermonSearch(state: SegmentStoreState, collapsed: CollapsedColumn, containerRef: React.RefObject<HTMLDivElement>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // The cell itself, not its number: rows arriving or being deleted must not move the search elsewhere.
  const [current, setCurrent] = useState<SearchMatch | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const outlinedRef = useRef<HTMLElement | null>(null);
  // Read by the grid's auto-scroll: new text must not pull the view away from a result.
  const openRef = useRef(open);
  openRef.current = open;

  const matches = useMemo(
    () => (open ? findMatches(selectOrdered(state), query, collapsed) : []),
    [open, state, query, collapsed],
  );
  const index = matches.findIndex(m => same(m, current));

  const outline = useCallback((el: HTMLElement | null) => {
    if (outlinedRef.current) outlinedRef.current.style.outline = '';
    outlinedRef.current = el;
    if (el) {
      el.style.outline = '3px solid #f59e0b';
      el.style.outlineOffset = '-3px';
    }
  }, []);

  const show = useCallback((match: SearchMatch | null) => {
    setCurrent(match);
    const el = match
      ? containerRef.current?.querySelector<HTMLElement>(`[data-segment-id="${match.id}"][data-cell="${match.cell}"]`) ?? null
      : null;
    outline(el);
    el?.scrollIntoView({ block: 'center' });
  }, [containerRef, outline]);

  const changeQuery = useCallback((value: string) => {
    setQuery(value);
    show(findMatches(selectOrdered(state), value, collapsed)[0] ?? null);
  }, [state, collapsed, show]);

  const step = useCallback((by: 1 | -1) => {
    if (!matches.length) return;
    const from = index < 0 ? (by === 1 ? -1 : 0) : index;
    show(matches[(from + by + matches.length) % matches.length]);
  }, [matches, index, show]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setCurrent(null);
    outline(null);
  }, [outline]);

  const openSearch = useCallback(() => {
    setOpen(true);
    // Already open: select the old word so typing replaces it.
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      if (!isSearchChord(e, isMacPlatform)) return;
      // The browser's own find cannot see the text inside the cells.
      e.preventDefault(); e.stopPropagation();
      openSearch();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [openSearch]);

  return { open, openRef, query, count: matches.length, index, inputRef, changeQuery, step, close, openSearch };
}
