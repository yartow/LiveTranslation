// "Summary": pick a saved transcript (or a service split over several), have the sermon translation
// model summarise the sermon in it, and read / copy / download the result. The server writes it beside
// the transcript as <name>-summary.md (Medium), -summary-small.md or -summary-large.md
// (server/lib/sermon-summary.ts).

import { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import { Copy, Download, FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useLatest } from '@/hooks/useLatest';
import {
  fetchSummary, fetchTranscripts, requestSummary, summaryBoundaries,
  type SavedSummary, type SummaryModelSettings, type TranscriptInfo,
} from '@/lib/sermon/summary-client';
import { DEFAULT_SUMMARY_SIZE, SUMMARY_SIZES, type SummarySize } from '../../../../shared/summary-size';

interface SummaryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Writes this page's own transcript first; resolves its path, or null when there is nothing to save. */
  saveCurrent: () => Promise<string | null>;
  modelSettings: SummaryModelSettings;
}

const baseName = (file: string) => file.split(/[\\/]/).pop() ?? file;
const SIZE_LABELS: Record<SummarySize, string> = { small: 'Small', medium: 'Medium', large: 'Large' };
const message = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

const MARKDOWN_STYLE =
  'text-sm leading-relaxed space-y-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:pt-2 [&_h2]:font-semibold ' +
  '[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-4 [&_blockquote]:pl-3 [&_hr]:border-border';

export default function SummaryDialog({ open, onOpenChange, saveCurrent, modelSettings }: SummaryDialogProps) {
  const [list, setList] = useState<TranscriptInfo[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [size, setSize] = useState<SummarySize>(DEFAULT_SUMMARY_SIZE);
  /** A summary is being looked at but the chosen size has none yet (names its transcript). */
  const [missing, setMissing] = useState('');
  /** The transcript whose saved summary is being fetched. */
  const [loading, setLoading] = useState('');
  const viewRef = useRef(0); // drops the answer to a summary request that was overtaken
  const [result, setResult] = useState<SavedSummary | null>(null);
  const [working, setWorking] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const saveCurrentRef = useLatest(saveCurrent);

  const show = useCallback((saved: SavedSummary | null) => {
    viewRef.current++;
    setMissing('');
    setLoading('');
    setResult(saved);
    setConfirmReplace(false);
    setCopied(false);
  }, []);

  // Opening: save this page's transcript, list what there is, select it (else the newest), and show
  // its summary at once if it has one. Closing cancels a running summary.
  useEffect(() => {
    if (!open) return;
    let current = true;
    setList(null);
    setSelected([]);
    setSize(DEFAULT_SUMMARY_SIZE);
    setError('');
    setWorking(false);
    show(null);
    (async () => {
      let own = '';
      try {
        own = baseName(await saveCurrentRef.current() ?? '');
      } catch (err) {
        if (current) setError(`This page's transcript could not be saved: ${message(err)}`);
      }
      const transcripts = await fetchTranscripts();
      if (!current) return;
      setList(transcripts);
      const first = transcripts.find(t => t.name === own) ?? transcripts[0];
      if (!first) return;
      setSelected([first.name]);
      if (first.summaries.includes(DEFAULT_SUMMARY_SIZE)) {
        setLoading(first.name);
        const request = viewRef.current;
        const saved = await fetchSummary(first.name, DEFAULT_SUMMARY_SIZE);
        if (current && request === viewRef.current) show(saved);
      }
    })().catch(err => {
      if (!current) return;
      setLoading('');
      setError(message(err));
    });
    return () => {
      current = false;
      abortRef.current?.abort();
    };
  }, [open, saveCurrentRef, show]);

  const files = [...selected].sort(); // time order; the summary is named after the first
  const has = (name: string, s: SummarySize) => list?.find(t => t.name === name)?.summaries.includes(s) === true;
  const existing = has(files[0], size);
  // The transcript whose summary is on screen, or was asked for in a size it does not have.
  const viewing = result !== null || missing !== '' || loading !== '';

  const summarise = async (overwrite: boolean) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setWorking(true);
    setError('');
    show(null);
    try {
      const saved = await requestSummary(files, size, overwrite, modelSettings, controller.signal);
      if (controller.signal.aborted) return;
      show(saved);
      setList(l => l?.map(t => (t.name === files[0] && !t.summaries.includes(size) ? { ...t, summaries: [...t.summaries, size] } : t)) ?? l);
    } catch (err) {
      if (!controller.signal.aborted) setError(message(err));
    } finally {
      if (abortRef.current === controller) setWorking(false);
    }
  };

  const view = async (name: string, wanted: SummarySize) => {
    setError('');
    if (files[0] !== name) setSelected([name]);
    show(null);
    setLoading(name);
    const request = viewRef.current;
    try {
      const saved = await fetchSummary(name, wanted);
      if (request === viewRef.current) show(saved);
    } catch (err) {
      if (request !== viewRef.current) return;
      setLoading('');
      setError(message(err));
    }
  };

  const chooseSize = (next: SummarySize) => {
    if (next === size) return;
    setSize(next);
    setConfirmReplace(false);
    if (!viewing) return;
    // Switching while looking at (or loading) a summary: the same transcript in the new size, or offer to make it.
    const name = loading || missing || files[0];
    if (has(name, next)) {
      void view(name, next);
    } else {
      show(null);
      setError('');
      setMissing(name);
    }
  };

  const toggle = (name: string, on: boolean) => {
    setConfirmReplace(false);
    setMissing('');
    setSelected(s => (on ? [...s, name] : s.filter(n => n !== name)));
  };

  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(() => setCopied(true), () => setError('Copying was not allowed by the browser'));
  };

  const download = (saved: SavedSummary) => {
    const url = URL.createObjectURL(new Blob([saved.summary], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = baseName(saved.file);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const boundaries = result ? summaryBoundaries(result.summary) : null;
  const replaceQuestion = confirmReplace && (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm" role="alert">
      <span className="flex-1">Replace the existing summary?</span>
      <Button size="sm" variant="destructive" onClick={() => summarise(true)} data-testid="button-summary-replace">Replace</Button>
      <Button size="sm" variant="outline" onClick={() => setConfirmReplace(false)}>Keep it</Button>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full max-w-[calc(100vw-2rem)] sm:max-w-3xl max-h-[85vh] flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Sermon summary</DialogTitle>
          <DialogDescription className="break-all">
            {result ? `Saved as ${result.file}` : 'Choose the transcript. Tick more than one if a service was recorded in parts.'}
          </DialogDescription>
        </DialogHeader>

        {error && <p className="text-sm text-destructive" role="alert" data-testid="summary-error">{error}</p>}

        <div className="flex gap-1" role="group" aria-label="Summary size">
          {SUMMARY_SIZES.map(s => (
            <Button
              key={s}
              size="sm"
              variant={s === size ? 'default' : 'outline'}
              aria-pressed={s === size}
              disabled={working}
              onClick={() => chooseSize(s)}
              data-testid={`button-summary-size-${s}`}
            >
              {SIZE_LABELS[s]}
            </Button>
          ))}
        </div>

        {working ? (
          <div className="flex flex-col items-center gap-3 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-6 w-6 animate-spin" />
            Summarising… this can take up to a minute.
            <Button variant="outline" size="sm" onClick={() => { abortRef.current?.abort(); setWorking(false); }}>Cancel</Button>
          </div>
        ) : result && boundaries ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto space-y-3 pr-1">
              {(boundaries.start || boundaries.end) && (
                <div className="rounded-md border border-primary/40 bg-primary/5 p-3 text-sm space-y-1" data-testid="summary-boundaries">
                  <p className="font-medium">Check that this is the sermon</p>
                  <p><span className="text-muted-foreground">Starts: </span>{boundaries.start || 'not given'}</p>
                  <p><span className="text-muted-foreground">Ends: </span>{boundaries.end || 'not given'}</p>
                  {boundaries.confidence && <p><span className="text-muted-foreground">Confidence: </span>{boundaries.confidence}</p>}
                </div>
              )}
              <div className={MARKDOWN_STYLE} data-testid="summary-text">
                <ReactMarkdown skipHtml remarkPlugins={[remarkBreaks]} disallowedElements={['a', 'img']} unwrapDisallowed>
                  {result.summary}
                </ReactMarkdown>
              </div>
            </div>
            {replaceQuestion}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => copy(result.summary)}><Copy className="w-3.5 h-3.5" />{copied ? 'Copied' : 'Copy'}</Button>
              <Button size="sm" variant="outline" onClick={() => download(result)}><Download className="w-3.5 h-3.5" />Download</Button>
              <div className="flex-1" />
              <Button size="sm" variant="outline" onClick={() => show(null)} data-testid="button-summary-back">Other transcripts</Button>
              <Button size="sm" variant="outline" onClick={() => setConfirmReplace(true)} data-testid="button-summary-again">Make a new one</Button>
            </div>
          </>
        ) : missing ? (
          <div className="flex flex-col items-start gap-3 py-6 text-sm">
            <p className="text-muted-foreground">No {size} summary of this transcript yet.</p>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => summarise(false)} data-testid="button-summary-make">
                <FileText className="w-3.5 h-3.5" />Make it
              </Button>
              <Button size="sm" variant="outline" onClick={() => show(null)}>Other transcripts</Button>
            </div>
          </div>
        ) : list === null || loading ? (
          !error && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : list.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No saved transcripts yet. One is saved when you stop recording.</p>
        ) : (
          <>
            <ul className="min-h-0 flex-1 overflow-y-auto divide-y divide-border rounded-md border border-border">
              {list.map(t => (
                <li key={t.name} className="flex items-start gap-3 p-3">
                  <Checkbox
                    id={`summary-${t.name}`}
                    checked={selected.includes(t.name)}
                    onCheckedChange={on => toggle(t.name, on === true)}
                    className="mt-0.5"
                  />
                  <label htmlFor={`summary-${t.name}`} className="min-w-0 flex-1 cursor-pointer">
                    <span className="block text-sm font-medium">
                      {t.name.slice(0, 10)}
                      <span className="font-normal text-muted-foreground">
                        {' '}· saved {new Date(t.modified).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {Math.max(1, Math.round(t.size / 1024))} KB
                      </span>
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{t.preview}</span>
                  </label>
                  {t.summaries.length > 0 && (
                    <span className="text-xs text-muted-foreground" title={`Saved: ${t.summaries.map(s => SIZE_LABELS[s]).join(', ')}`}>
                      {t.summaries.map(s => SIZE_LABELS[s][0]).join(' ')}
                    </span>
                  )}
                  {t.summaries.includes(size) && (
                    <Button size="sm" variant="ghost" onClick={() => view(t.name, size)}>View summary</Button>
                  )}
                </li>
              ))}
            </ul>
            {replaceQuestion}
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={files.length === 0 || files.length > 6}
                onClick={() => (existing ? setConfirmReplace(true) : summarise(false))}
                data-testid="button-summarise"
              >
                <FileText className="w-3.5 h-3.5" />
                Summarise
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
