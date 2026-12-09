// Finding a word in the sermon grid (Cmd/Ctrl+F): which cells contain it, ignoring case.
import type { CellKind } from './focus-cell';
import type { CollapsedColumn } from './layout';

export interface SearchMatch { id: string; cell: CellKind }

export interface SearchableRow { id: string; sourceText: string; translatedText: string }

/** Every cell containing `query`, top to bottom, Dutch before English. A hidden column is not searched. */
export function findMatches(rows: SearchableRow[], query: string, collapsed: CollapsedColumn = 'none'): SearchMatch[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const matches: SearchMatch[] = [];
  for (const row of rows) {
    if (collapsed !== 'source' && row.sourceText.toLocaleLowerCase().includes(needle)) matches.push({ id: row.id, cell: 'source' });
    if (collapsed !== 'target' && row.translatedText.toLocaleLowerCase().includes(needle)) matches.push({ id: row.id, cell: 'target' });
  }
  return matches;
}
