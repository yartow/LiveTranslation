import { Trash2, Undo2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface DeleteBarProps {
  selectedCount: number;
  /** Rows removed by the last deletion that can still be undone (0 = none). */
  deletedCount: number;
  onDeleteSelected: () => void;
  onClearSelection: () => void;
  onUndo: () => void;
  onDismissUndo: () => void;
}

const rows = (n: number) => `${n} ${n === 1 ? 'row' : 'rows'}`;

/** Floats over the bottom of the grid: "delete the ticked rows", and "undo" after a deletion. */
export default function DeleteBar({ selectedCount, deletedCount, onDeleteSelected, onClearSelection, onUndo, onDismissUndo }: DeleteBarProps) {
  if (!selectedCount && !deletedCount) return null;
  return (
    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-3 whitespace-nowrap rounded-full border border-border bg-popover text-popover-foreground px-3 py-1.5 text-xs shadow-md">
      {selectedCount > 0 && (
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="destructive" onClick={onDeleteSelected} data-testid="button-delete-selected">
            <Trash2 className="w-3.5 h-3.5 mr-1" /> Delete {rows(selectedCount)}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClearSelection} data-testid="button-clear-selection">Cancel</Button>
        </div>
      )}
      {deletedCount > 0 && (
        <div className="flex items-center gap-1.5" role="status">
          <span>Deleted {rows(deletedCount)}</span>
          <Button size="sm" variant="outline" onClick={onUndo} data-testid="button-undo-delete">
            <Undo2 className="w-3.5 h-3.5 mr-1" /> Undo
          </Button>
          <button type="button" onClick={onDismissUndo} className="p-1 text-muted-foreground hover:text-foreground" aria-label="Dismiss" data-testid="button-dismiss-undo">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
