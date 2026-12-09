// Every stored service record: open one, or delete it (after a question).

import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { deleteServiceRecord, fetchServices, formatDuration, formatUsd, type ServiceSummaryDto } from '@/lib/sermon/stats-client';

const message = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

export default function ServiceList({ currentId, onOpen, onError }: { currentId: string; onOpen: (id: string) => void; onError: (message: string) => void }) {
  const [list, setList] = useState<ServiceSummaryDto[] | null>(null);
  const [asking, setAsking] = useState('');

  useEffect(() => {
    let current = true;
    fetchServices().then(l => { if (current) setList(l); }, err => { if (current) onError(message(err)); });
    return () => { current = false; };
  }, [onError]);

  const remove = (id: string) => deleteServiceRecord(id).then(
    () => { setList(l => l?.filter(s => s.id !== id) ?? l); setAsking(''); },
    err => onError(message(err)),
  );

  if (!list) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (list.length === 0) return <p className="text-sm text-muted-foreground">No records yet.</p>;

  return (
    <ul className="divide-y divide-border rounded-md border border-border" data-testid="service-list">
      {list.map(s => {
        const time = new Date(s.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const name = s.title || s.mainTheme || s.preacher || 'Untitled';
        return (
          <li key={s.id} className="p-2 text-sm">
            <div className="flex items-center gap-2">
              <button type="button" className={`min-w-0 flex-1 text-left hover:underline${s.notSermon ? ' opacity-60' : ''}`} onClick={() => onOpen(s.id)}>
                <span className="block font-medium">{s.serviceDate} {time}{s.id === currentId ? ' · this page' : ''}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {s.notSermon ? 'Not a sermon · ' : ''}{name} · {formatDuration(s.recordingSeconds)} · {formatUsd(s.costUsd)}{s.note ? ` · ${s.note}` : ''}
                </span>
              </button>
              <Button size="icon" variant="ghost" onClick={() => setAsking(s.id)} aria-label={`Delete the record of ${s.serviceDate} ${time}`}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            {asking === s.id && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-2" role="alert">
                <span className="flex-1">Delete these statistics for good? Saved transcripts and summaries stay.</span>
                <Button size="sm" variant="destructive" onClick={() => void remove(s.id)}>Delete</Button>
                <Button size="sm" variant="outline" onClick={() => setAsking('')}>Keep it</Button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
