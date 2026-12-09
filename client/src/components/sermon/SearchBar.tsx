import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { useSermonSearch } from '@/hooks/useSermonSearch';

export default function SearchBar({ search }: { search: ReturnType<typeof useSermonSearch> }) {
  const { query, count, index, inputRef, changeQuery, step, close } = search;
  return (
    <div className="absolute right-2 top-9 z-20 flex items-center gap-1 rounded-md border border-border bg-background p-1 shadow-md" role="search" data-testid="search-bar">
      <Input
        ref={inputRef}
        autoFocus
        value={query}
        onChange={e => changeQuery(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          if (e.key === 'Escape') { e.preventDefault(); close(); }
        }}
        placeholder="Search"
        aria-label="Search the transcript and translation"
        className="h-8 w-44"
        data-testid="input-search"
      />
      <span className="min-w-[4.5rem] text-center text-xs tabular-nums text-muted-foreground" role="status" data-testid="search-count">
        {!query.trim() ? '' : count === 0 ? 'Not found' : index < 0 ? `${count} found` : `${index + 1} of ${count}`}
      </span>
      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => step(-1)} disabled={!count} aria-label="Previous result" title="Previous (Shift+Enter)">
        <ChevronUp className="h-4 w-4" />
      </Button>
      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => step(1)} disabled={!count} aria-label="Next result" title="Next (Enter)">
        <ChevronDown className="h-4 w-4" />
      </Button>
      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={close} aria-label="Close search" title="Close (Esc)">
        <X className="h-4 w-4" />
      </Button>
    </div>
  );
}
