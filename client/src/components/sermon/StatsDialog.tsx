import { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { ActiveInterval } from '@/lib/sermon/activity';
import ServiceList from './ServiceList';
import ServiceRecordDetails from './ServiceRecordDetails';
import type { ServiceContext } from '@/lib/sermon/service-context';
import {
  fetchStats, formatDuration, formatUsd, plannedPassageRefs, requestAnalysis, type AnalysisRowDto, type ServiceStatsDto,
} from '@/lib/sermon/stats-client';

export interface StatsModelSettings {
  translationProvider: 'openai' | 'claude' | 'ollama';
  model?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
}

interface StatsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  /** Read when the dialog opens and when analysing (nothing re-renders for the recording's periods). */
  getActivity: (sessionId: string) => { intervals: ActiveInterval[]; seconds: number };
  getRows: () => AnalysisRowDto[];
  serviceContext: ServiceContext;
  modelSettings: StatsModelSettings;
  /** Actions → "Analyse service" opens this dialog and starts the analysis at once. */
  analyseOnOpen: boolean;
  onAnalyseStarted: () => void;
}

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in the local time zone

function Row({ label, value, hint, testId }: { label: string; value: string; hint?: string; testId: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5" data-testid={testId}>
      <dt className="text-sm">{label}{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}</dt>
      <dd className="text-sm font-medium tabular-nums text-right">{value}</dd>
    </div>
  );
}

// Actions → Stats: what this service cost in model calls, how long it was recorded and how long the sermon was,
// and the stored statistics record (also saved in the stats database for analysis later, see stats-db.ts).
export default function StatsDialog({ open, onOpenChange, sessionId, getActivity, getRows, serviceContext, modelSettings, analyseOnOpen, onAnalyseStarted }: StatsDialogProps) {
  const [stats, setStats] = useState<ServiceStatsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [analysing, setAnalysing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  // Which record is shown (this page's, or one picked from the list), and whether the list is showing.
  const [viewId, setViewId] = useState(sessionId);
  const [listing, setListing] = useState(false);
  const isOwn = viewId === sessionId;

  const load = useCallback(async (id: string) => {
    setStats(null);
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      setStats(await fetchStats(id, controller.signal));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not read the statistics');
    } finally {
      if (controllerRef.current === controller) setLoading(false);
    }
  }, []);

  const analyse = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setAnalysing(true);
    setError(null);
    try {
      const activity = getActivity(sessionId);
      setStats(await requestAnalysis({
        sessionId,
        rows: getRows(),
        activity: activity.intervals,
        recordingSeconds: activity.intervals.length > 0 ? activity.seconds : null,
        serviceContext: { title: serviceContext.title, preacher: serviceContext.preacher, passages: serviceContext.passages },
        plannedPassages: plannedPassageRefs(serviceContext.passages),
        serviceDate: today(),
        translationProvider: modelSettings.translationProvider,
        model: modelSettings.model || undefined,
        openaiApiKey: modelSettings.openaiApiKey || undefined,
        anthropicApiKey: modelSettings.anthropicApiKey || undefined,
        ollamaBaseUrl: modelSettings.ollamaBaseUrl || undefined,
        ollamaModel: modelSettings.ollamaModel || undefined,
      }, controller.signal));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'The analysis failed');
    } finally {
      if (controllerRef.current === controller) setAnalysing(false);
    }
  }, [sessionId, getActivity, getRows, serviceContext, modelSettings]);

  useEffect(() => {
    if (!open) { controllerRef.current?.abort(); return; }
    setRecordingSeconds(getActivity(sessionId).seconds);
    setViewId(sessionId);
    setListing(false);
    if (analyseOnOpen) { onAnalyseStarted(); void analyse(); } else void load(sessionId);
    return () => controllerRef.current?.abort();
    // Runs when the dialog opens; analyse/load change with the settings and must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const openRecord = (id: string) => {
    setViewId(id);
    setListing(false);
    void load(id);
  };

  const service = stats?.service ?? null;
  const t = stats?.totals;
  const tags = (kind: string) => (stats?.tags ?? []).filter(x => x.kind === kind).map(x => x.value);
  // The page knows the recording time better than the database (which only has it after an analysis).
  const recording = Math.max(isOwn ? recordingSeconds : 0, service?.recordingSeconds ?? 0) || null;
  const analysed = !!service?.analysedAt;
  const preacher = service?.preacher ? `${service.preacher}${service.preacherSource === 'guessed' ? ' (guessed from the transcript)' : ''}` : '–';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full max-w-[calc(100vw-2rem)] sm:max-w-lg max-h-[85vh] overflow-y-auto" data-testid="stats-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><BarChart3 className="h-4 w-4" />{listing ? 'All service records' : isOwn ? 'Stats for this service' : `Stats for ${service?.serviceDate ?? 'a service'}`}</DialogTitle>
          <DialogDescription>
            Costs are estimates from list prices{stats ? ` (as of ${stats.pricesAsOf})` : ''}; the provider's usage page is the exact figure.
          </DialogDescription>
        </DialogHeader>

        {error && <p className="rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert" data-testid="stats-error">{error}</p>}
        {(loading || analysing) && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" />{analysing ? 'Analysing the service — two model calls, about 20 s…' : 'Loading…'}
          </p>
        )}

        <Button
          size="sm" variant="outline" className="justify-self-start" disabled={analysing}
          onClick={() => { setError(null); if (listing) openRecord(sessionId); else setListing(true); }}
          data-testid="button-all-records"
        >
          {listing ? 'Back to this service' : 'All records'}
        </Button>

        {listing ? <ServiceList currentId={sessionId} onOpen={openRecord} onError={setError} /> : (<>
        {service?.notSermon && <p className="text-sm text-muted-foreground" data-testid="stats-not-sermon">Marked as not a sermon: left out of the statistics.</p>}
        <dl className="divide-y divide-border" data-testid="stats-list">
          <Row testId="stat-openai" label="Cost for using OpenAI API" value={formatUsd(t?.openaiUsd)} hint={t ? `${t.openaiTokens.toLocaleString()} tokens` : undefined} />
          <Row testId="stat-anthropic" label="Cost for Anthropic API" value={formatUsd(t?.anthropicUsd)} hint={t ? `${t.anthropicTokens.toLocaleString()} tokens` : undefined} />
          {t?.incomplete && <p className="py-1.5 text-xs text-amber-700 dark:text-amber-400">Some calls used a model without a known price, so these costs are a minimum.</p>}
          <Row testId="stat-recording" label="Duration of recording" hint="pauses not counted" value={formatDuration(recording)} />
          <Row
            testId="stat-sermon" label="Duration of sermon"
            hint={analysed ? `where it starts and ends is guessed (${service?.boundaryConfidence || 'confidence unknown'})${service?.sermonTiming === 'estimated' ? '; pauses unknown' : ''}` : 'press “Analyse service”'}
            value={analysed ? formatDuration(service?.sermonSeconds) : '–'}
          />
          <Row
            testId="stat-words" label="Number of words used in sermon"
            hint={analysed ? `${(service?.sermonWordsNl ?? 0).toLocaleString()} Dutch · ${(service?.sermonWordsEn ?? 0).toLocaleString()} English` : undefined}
            value={analysed ? (service?.sermonWordsEn ?? 0).toLocaleString() : '–'}
          />
        </dl>

        {analysed && (
          <div className="space-y-2 text-sm" data-testid="stats-analysis">
            <p><span className="text-muted-foreground">Preacher:</span> {preacher}</p>
            {service?.mainTheme && <p><span className="text-muted-foreground">Main theme:</span> {service.mainTheme}</p>}
            {(['main', 'quoted', 'planned'] as const).map(source => {
              const list = (stats?.passages ?? []).filter(p => p.source === source);
              return list.length > 0 && (
                <p key={source}>
                  <span className="text-muted-foreground">{{ main: 'Preached from', quoted: 'Also quoted', planned: 'Planned passages' }[source]}:</span> {list.map(p => p.label).join(', ')}
                </p>
              );
            })}
            {(stats?.passages ?? []).length === 0 && tags('bible_book').length > 0 && (
              // An analysis made before passages were stored: only the book names exist. Analyse again for chapters.
              <p><span className="text-muted-foreground">Bible books:</span> {tags('bible_book').join(', ')} <span className="text-xs text-muted-foreground">(chapters: analyse again)</span></p>
            )}
            {(['theme', 'topic', 'motif'] as const).map(kind => tags(kind).length > 0 && (
              <p key={kind}>
                <span className="text-muted-foreground">{{ theme: 'Themes', topic: 'Topics', motif: 'Motifs' }[kind]}:</span> {tags(kind).join(', ')}
              </p>
            ))}
            {service?.summaryText && <p className="text-muted-foreground">{service.summaryText}</p>}
          </div>
        )}

        {stats && stats.stored && <ServiceRecordDetails
          id={viewId} stats={stats} onError={setError}
          onNotSermonChange={notSermon => setStats(s => (s?.service ? { ...s, service: { ...s.service, notSermon } } : s))}
        />}

        <div className="flex items-center justify-between gap-2 pt-1">
          <p className="text-[11px] text-muted-foreground">
            {stats && !stats.stored ? 'The statistics database is not available: nothing is saved.' : 'Saved on this computer in data/stats/services.sqlite.'}
          </p>
          {isOwn && (
            <Button size="sm" onClick={() => void analyse()} disabled={analysing || loading} data-testid="button-analyse">
              {analysed ? 'Analyse again' : 'Analyse service'}
            </Button>
          )}
        </div>
        </>)}
      </DialogContent>
    </Dialog>
  );
}
