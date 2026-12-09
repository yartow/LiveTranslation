// The measured part of one service's record in the Stats dialog, and the operator's one-line note.

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { saveNotSermon, saveServiceNote, type ServiceStatsDto } from '@/lib/sermon/stats-client';

const share = (edited: number, rows: number) => (rows ? `${Math.round((100 * edited) / rows)}% (${edited} of ${rows} rows)` : '–');
const secs = (ms: number | null) => (ms === null ? '–' : `${(ms / 1000).toFixed(1)} s`);

function Line({ label, value }: { label: string; value: string }) {
  return <p><span className="text-muted-foreground">{label}:</span> {value}</p>;
}

interface Props {
  id: string;
  stats: ServiceStatsDto;
  onError: (message: string) => void;
  onNotSermonChange: (notSermon: boolean) => void;
}

export default function ServiceRecordDetails({ id, stats, onError, onNotSermonChange }: Props) {
  const service = stats.service;
  const stored = service?.note ?? '';
  const [note, setNote] = useState(stored);
  const [saved, setSaved] = useState(stored);
  useEffect(() => { setNote(stored); setSaved(stored); }, [id, stored]);
  const storedNotSermon = service?.notSermon ?? false;
  const [notSermon, setNotSermon] = useState(storedNotSermon);
  useEffect(() => { setNotSermon(storedNotSermon); }, [id, storedNotSermon]);

  // Shown at once, put back if the server did not take it.
  const toggleNotSermon = (value: boolean) => {
    setNotSermon(value);
    onNotSermonChange(value);
    saveNotSermon(id, value).catch(err => {
      setNotSermon(!value);
      onNotSermonChange(!value);
      onError(err instanceof Error ? err.message : 'The change was not saved');
    });
  };

  const save = () => saveServiceNote(id, note).then(
    () => setSaved(note),
    err => onError(err instanceof Error ? err.message : 'The note was not saved'),
  );
  const c = service?.correction, r = service?.reliability, u = service?.settings;

  return (
    <div className="space-y-3 text-sm" data-testid="stats-record">
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void save(); }}>
        <Input value={note} onChange={e => setNote(e.target.value)} maxLength={300} placeholder="Note, e.g. mic too soft" aria-label="Note about this service" />
        <Button type="submit" size="sm" variant="outline" disabled={note === saved}>{note === saved && saved ? 'Saved' : 'Save note'}</Button>
      </form>
      <label className="flex items-center gap-2">
        <Switch checked={notSermon} onCheckedChange={toggleNotSermon} data-testid="switch-not-sermon" />
        <span>Not a sermon — leave out of the statistics</span>
      </label>
      {c && (
        <div>
          <p className="font-medium">Your corrections</p>
          <Line label="Dutch" value={share(c.nlEdited, c.nlRows)} />
          <Line label="English" value={share(c.enEdited, c.enRows)} />
        </div>
      )}
      {r && (
        <div>
          <p className="font-medium">Reliability</p>
          <Line label="Transcription delay" value={`typical ${secs(r.typicalDelayMs)}, worst ${secs(r.worstDelayMs)}`} />
          <Line label="Failed translation" value={`${r.translationFailures} of ${r.translations} calls, ${r.failedRows ?? 0} single rows${r.rateLimited ? ` (${r.rateLimited} rate limited)` : ''}`} />
          <Line label="Reconnects" value={String(r.reconnects)} />
          <Line label="Microphone failovers" value={String(r.micFailovers)} />
        </div>
      )}
      {stats.songs.length > 0 && <Line label="Songs" value={stats.songs.map(s => s.title || s.songId).join(', ')} />}
      {u && (
        <div>
          <p className="font-medium">Settings used</p>
          <Line label="Speech" value={`${u.speechEngine}, correction ${u.speechCorrection}`} />
          <Line label="Translator" value={u.translator} />
          <Line label="Glossary" value={u.glossary} />
          <Line label="Microphone" value={`${u.microphone || 'unknown'} (gain ${u.gain}×, block ${u.blockSeconds} s)`} />
          {u.appVersion && <Line label="App version" value={u.appVersion} />}
        </div>
      )}
    </div>
  );
}
