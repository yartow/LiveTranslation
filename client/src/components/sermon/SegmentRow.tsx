import { memo } from 'react';
import { AlertCircle, AlertTriangle, BookOpen, Clock, Loader2, Music, RefreshCw, Scale, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Segment } from '@/lib/sermon/segment-model';
import { hasNoSource, type SegmentAction } from '@/lib/sermon/segment-store';
import { isMacPlatform } from '@/lib/platform';
import SourceCell from './SourceCell';
import TargetCell from './TargetCell';
import type { SourceSelection } from './AddToGlossaryBubble';
import type { CellKind } from '@/lib/sermon/focus-cell';
import type { ConfidenceStore } from '@/lib/sermon/confidence-store';

function GlossaryWarningText({ warnings }: { warnings: NonNullable<Segment['glossaryWarnings']> }) {
  return (
    <div className="space-y-1">
      <div className="font-medium">Glossary: expected term missing</div>
      <ul className="space-y-0.5">
        {warnings.map((w, i) => (
          <li key={i}>
            “{w.term}” should be “{w.expected}”
          </li>
        ))}
      </ul>
    </div>
  );
}

const REFRESH_ONE_HINT = isMacPlatform ? '⌘⏎' : 'Ctrl+⏎';
// A finger needs more than a 14 px icon; the negative margin keeps the row from growing by as much.
const TOUCH = 'max-md:p-2 max-md:-my-1 ';

interface SegmentRowProps {
  segment: Segment;
  dispatch: React.Dispatch<SegmentAction>;
  activeSegmentIdRef: React.MutableRefObject<string | null>;
  onRefreshOne: (id: string) => void;
  flushersRef: React.MutableRefObject<Map<string, () => void>>;
  onSelectText: (selection: SourceSelection | null) => void;
  onEnterNext: (id: string, cell: CellKind) => void;
  confidenceStore: ConfidenceStore;
  onLyricsLink: (id: string, cell: CellKind, link: string) => void;
  /** Ticked for "delete selected". */
  selected: boolean;
  /** The row's checkbox; `range` = Shift was held (select everything since the last one clicked). Must be stable. */
  onToggleSelect: (id: string, range: boolean) => void;
  /** The row's × button. Must be stable. */
  onDelete: (id: string) => void;
}

// Single scroll-container row: source and target are two flex children of
// ONE row, not two independently-scrolled panes (plan §6) — that is what
// makes left/right alignment exact by construction, with no scroll-sync
// logic to get wrong.
//
// Memoized on the segment object reference. Because segment-store.ts only
// ever replaces the touched id's object, appending a new segment or
// translating a different one re-renders zero unrelated rows — that's the
// primary mechanism (ahead of the uncontrolled-input trick in SourceCell)
// behind "editing survives new segments streaming in".
function SegmentRowImpl({ segment, dispatch, activeSegmentIdRef, onRefreshOne, flushersRef, onSelectText, onEnterNext, confidenceStore, onLyricsLink, selected, onToggleSelect, onDelete }: SegmentRowProps) {
  return (
    <div
      className={'flex items-stretch flex-col md:flex-row border-b border-border/60 last:border-b-0' + (selected ? ' bg-destructive/10' : '')}
      data-testid={`row-${segment.id}`}
    >
      <div className="flex-1 min-w-0 md:border-r border-border/60 group-data-[collapsed=source]/grid:hidden">
        <SourceCell segment={segment} dispatch={dispatch} activeSegmentIdRef={activeSegmentIdRef} flushersRef={flushersRef} onSelectText={onSelectText} onEnterNext={onEnterNext} confidenceStore={confidenceStore} onLyricsLink={onLyricsLink} />
      </div>

      <div className="flex md:flex-col items-center justify-center md:w-7 shrink-0 py-1 md:py-2.5">
        {segment.lyrics && (
          <span
            role="img"
            aria-label={segment.lyrics.title ? `Song: ${segment.lyrics.title}` : 'Song lyrics'}
            title={segment.lyrics.part === 'pending' ? 'Paste an AllSongs song link into this row' : `Song lyrics${segment.lyrics.title ? ` — ${segment.lyrics.title}` : ''} (from AllSongs)`}
          >
            <Music className="w-3.5 h-3.5 text-violet-500/80" data-testid={`lyrics-badge-${segment.id}`} />
          </span>
        )}
        {segment.status === 'TRANSLATING' && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onRefreshOne(segment.id)}
            className={TOUCH + "text-muted-foreground hover:text-foreground transition-colors"}
            aria-label="Retry if this stays stuck"
            title="Translating — click to retry if this stays stuck"
            data-testid={`refresh-${segment.id}`}
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          </button>
        )}
        {segment.status === 'PROVISIONAL' && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onRefreshOne(segment.id)}
            className={TOUCH + "text-muted-foreground hover:text-foreground transition-colors"}
            aria-label="Translate this provisional text now"
            title={`Provisional — translate now (${REFRESH_ONE_HINT})`}
            data-testid={`refresh-${segment.id}`}
          >
            <Clock className="w-3.5 h-3.5" />
          </button>
        )}
        {segment.status === 'ERROR' && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onRefreshOne(segment.id)}
            className={TOUCH + "text-destructive hover:opacity-70"}
            aria-label={`Retry — ${segment.error ?? 'error'}`}
            title={segment.error}
            data-testid={`retry-${segment.id}`}
          >
            <AlertCircle className="w-3.5 h-3.5" />
          </button>
        )}
        {(segment.status === 'EDITED' || segment.status === 'PENDING') && !hasNoSource(segment) && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onRefreshOne(segment.id)}
            className={TOUCH + "text-muted-foreground/50 hover:text-foreground transition-colors"}
            aria-label="Re-translate this segment"
            title={`Translate only this segment (${REFRESH_ONE_HINT})`}
            data-testid={`refresh-${segment.id}`}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        )}
        {segment.status === 'SCRIPTURE' && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => dispatch({ type: 'CLEAR_SCRIPTURE', id: segment.id, now: Date.now() })}
            className="text-blue-500/70 hover:text-foreground transition-colors"
            aria-label={`Scripture quote (${segment.scripture?.reference ?? ''}, ${segment.scripture?.version ?? ''}) — click to treat as a normal translation`}
            title={`${segment.scripture?.reference ?? 'Scripture quote'} (${segment.scripture?.version ?? ''}) — exact verse text, not a model translation. Click to translate it as a normal sentence.`}
            data-testid={`scripture-badge-${segment.id}`}
          >
            <BookOpen className="w-3.5 h-3.5" />
          </button>
        )}
        {segment.status === 'TRANSLATED' && segment.glossaryWarnings && segment.glossaryWarnings.length > 0 && (
          <Popover>
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    tabIndex={-1}
                    className="text-amber-500 hover:text-amber-600 transition-colors"
                    aria-label={`Glossary check: ${segment.glossaryWarnings.map(w => `${w.term} → ${w.expected}`).join(', ')}`}
                    data-testid={`glossary-warn-${segment.id}`}
                  >
                    <AlertTriangle className="w-4 h-4" />
                  </button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent side="right" className="max-w-xs">
                <GlossaryWarningText warnings={segment.glossaryWarnings} />
              </TooltipContent>
            </Tooltip>
            <PopoverContent side="right" className="w-auto max-w-xs p-3 text-sm">
              <GlossaryWarningText warnings={segment.glossaryWarnings} />
            </PopoverContent>
          </Popover>
        )}
        {segment.status === 'TRANSLATED' && segment.lowFidelity && (
          <span
            role="img"
            aria-label="This translation may differ from what was said"
            title={`Translated back to Dutch, this line matches what was said only ${Math.round((segment.fidelity ?? 0) * 100)}% — worth a look`}
          >
            <Scale className="w-3.5 h-3.5 text-amber-500/80" data-testid={`low-fidelity-${segment.id}`} />
          </span>
        )}
      </div>

      <div className="flex-1 min-w-0 group-data-[collapsed=target]/grid:hidden">
        <TargetCell segment={segment} dispatch={dispatch} activeSegmentIdRef={activeSegmentIdRef} onEnterNext={onEnterNext} onLyricsLink={onLyricsLink} />
        {segment.status === 'ERROR' && segment.error && (
          // Shown as text, not only as a tooltip: tooltips do not appear reliably in the app window.
          <p className="px-2 pb-1 text-xs text-destructive" role="alert" data-testid={`error-text-${segment.id}`}>
            {segment.error}
          </p>
        )}
      </div>

      <div className="flex items-center md:items-start justify-end md:justify-center gap-1.5 md:w-14 shrink-0 px-2 md:px-0 py-1 md:py-2.5">
        <label className="flex cursor-pointer max-md:p-2 max-md:-my-1">
          <input
            type="checkbox"
            tabIndex={-1}
            checked={selected}
            onChange={(e) => onToggleSelect(segment.id, (e.nativeEvent as MouseEvent).shiftKey)}
            className="w-5 h-5 md:w-3.5 md:h-3.5 accent-destructive cursor-pointer"
            aria-label="Select this row"
            title="Select this row (Shift+click selects a range)"
            data-testid={`select-${segment.id}`}
          />
        </label>
        <button
          type="button"
          tabIndex={-1}
          onClick={() => onDelete(segment.id)}
          className="rounded p-2 -my-1 md:p-0.5 md:my-0 text-muted-foreground/50 hover:text-destructive hover:bg-destructive/10 transition-colors"
          aria-label="Delete this row"
          title="Delete this row (Dutch and English)"
          data-testid={`delete-${segment.id}`}
        >
          <X className="w-5 h-5 md:w-4 md:h-4" />
        </button>
      </div>
    </div>
  );
}

export default memo(SegmentRowImpl, (prev, next) =>
  prev.segment === next.segment && prev.dispatch === next.dispatch &&
  prev.onRefreshOne === next.onRefreshOne && prev.flushersRef === next.flushersRef &&
  prev.onSelectText === next.onSelectText && prev.onEnterNext === next.onEnterNext &&
  prev.confidenceStore === next.confidenceStore && prev.onLyricsLink === next.onLyricsLink &&
  prev.selected === next.selected && prev.onToggleSelect === next.onToggleSelect && prev.onDelete === next.onDelete,
);
