import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

// Settings → Glossary: "Review AI-drafted terms". The server lists what a stronger model would change
// (POST /api/sermon/glossary/review); nothing is written until the operator accepts or keeps each
// proposal and presses Save (…/review/apply). Mirrors server/lib/glossary-lang-service.ts.

const HEADERS = { 'Content-Type': 'application/json', 'X-CTT-Restart': '1' };
const LANG_NAMES: Record<string, string> = { hi: 'Hindi', ta: 'Tamil', zh: 'Chinese (Simplified)', 'zh-TW': 'Chinese (Traditional)' };

interface RowRef { nl: string; en: string; category: string }
interface Change { lang: string; current: string; suggested: string; reason: string }
interface Proposal extends RowRef { changes: Change[] }
interface ReviewRun {
  mtimeMs: number; draftRows: number; reviewed: number; okRows: RowRef[]; proposals: Proposal[]; unanswered: number; error?: string;
}

const rowId = (r: RowRef) => `${r.nl}\u0000${r.en}\u0000${r.category}`;
const changeId = (r: RowRef, lang: string) => `${rowId(r)}\u0000${lang}`;

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: 'POST', headers: HEADERS, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

export default function GlossaryReview({ csv, disabled, onChanged }: { csv: string; disabled: boolean; onChanged: () => void }) {
  const [info, setInfo] = useState<{ drafts: number; perRun: number; model: string } | null>(null);
  const [busy, setBusy] = useState<'review' | 'save' | null>(null);
  const [run, setRun] = useState<ReviewRun | null>(null);
  // Per proposed change: true = accept the suggestion, false/absent = keep the current term.
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try { setInfo(await post('/api/sermon/glossary/review/count', { csv })); } catch { setInfo(null); }
  }, [csv]);
  useEffect(() => { void refresh(); }, [refresh]);

  async function startReview() {
    setBusy('review'); setError(''); setMessage(''); setRun(null);
    try {
      const result: ReviewRun = await post('/api/sermon/glossary/review', { csv });
      setRun(result);
      setAccepted({});
      if (result.error) setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review failed');
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!run) return;
    setBusy('save'); setError('');
    const decisions = [
      ...run.okRows.map(r => ({ ...r, accept: {} })),
      ...run.proposals.map(p => ({
        nl: p.nl, en: p.en, category: p.category,
        accept: Object.fromEntries(p.changes.filter(c => accepted[changeId(p, c.lang)]).map(c => [c.lang, c.suggested])),
      })),
    ];
    try {
      const result = await post('/api/sermon/glossary/review/apply', { csv, mtimeMs: run.mtimeMs, decisions });
      const changed = Object.values(accepted).filter(Boolean).length;
      setMessage(`Saved: ${result.updated} rows marked AI-reviewed, ${changed} terms replaced.${result.notFound ? ` ${result.notFound} rows could not be found and were left as they are.` : ''}`);
      setRun(null);
      onChanged();
      void refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(null);
    }
  }

  const drafts = info?.drafts ?? 0;
  return (
    <div className="rounded-md border border-border px-3 py-2 space-y-2" data-testid="glossary-review">
      <div>
        <p className="text-sm font-medium">Review AI-drafted Hindi / Tamil / Chinese terms</p>
        <p className="text-xs text-muted-foreground">
          Terms added with "Add to glossary" are drafted by a small model and marked <em>AI draft</em>. A stronger model
          ({info?.model ?? 'gpt-6.1-terra'}) checks them and proposes changes; you decide on each. "AI-reviewed" is a second opinion,
          not proof — a native reader still has the last word.
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={startReview} disabled={disabled || busy !== null || drafts === 0} data-testid="button-review-terms">
        {busy === 'review' ? 'Reviewing…' : drafts === 0 ? 'No AI-drafted terms to review' : `Review ${Math.min(drafts, info?.perRun ?? drafts)} AI-drafted terms${drafts > (info?.perRun ?? drafts) ? ` (of ${drafts})` : ''}`}
      </Button>
      {disabled && <p className="text-xs text-amber-600 dark:text-amber-400">Stop the recording first — the review uses API credit and rewrites the glossary file.</p>}
      {message && <p className="text-xs text-green-700 dark:text-green-400" role="status">{message}</p>}
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}

      {run && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {run.okRows.length} terms look fine · {run.proposals.length} with a suggestion
            {run.unanswered > 0 ? ` · ${run.unanswered} got no answer and stay AI draft` : ''}
          </p>
          {run.proposals.map(p => (
            <div key={rowId(p)} className="rounded border border-border p-2 text-xs space-y-1">
              <p className="font-medium">{p.en} <span className="font-normal text-muted-foreground">({p.nl})</span></p>
              {p.changes.map(c => {
                const id = changeId(p, c.lang);
                const take = !!accepted[id];
                return (
                  <div key={id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-muted-foreground w-36 shrink-0">{LANG_NAMES[c.lang] ?? c.lang}</span>
                    <span className={take ? 'line-through text-muted-foreground' : ''} lang={c.lang}>{c.current || '(empty)'}</span>
                    <span aria-hidden>→</span>
                    <span className={take ? 'font-semibold' : ''} lang={c.lang}>{c.suggested}</span>
                    <Button size="sm" variant={take ? 'default' : 'outline'} className="h-6 px-2 text-xs"
                      onClick={() => setAccepted(a => ({ ...a, [id]: !take }))}>
                      {take ? 'Accepted' : 'Accept'}
                    </Button>
                    {c.reason && <span className="basis-full text-muted-foreground">{c.reason}</span>}
                  </div>
                );
              })}
            </div>
          ))}
          <div className="flex gap-2">
            <Button size="sm" onClick={save} disabled={busy !== null} data-testid="button-review-save">
              {busy === 'save' ? 'Saving…' : 'Save review'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRun(null)} disabled={busy !== null}>Discard</Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Save marks every reviewed row AI-reviewed and replaces only the terms you accepted; the rest keep their current wording.
          </p>
        </div>
      )}
    </div>
  );
}
