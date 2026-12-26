// Thin client for POST /api/sermon/translate (server/routes.ts + server/lib/sermon-translate.ts).
// Kept separate from useTranslationQueue.ts so the hook's batching/debounce/
// staleness logic doesn't need to know about fetch or the wire format.

import type { ScriptureInfo } from './segment-model';

export interface ReadingCandidate {
  bookNumber: number;
  chapter: number;
  verse: number;
  /** Only the chapter was named: the server searches all of it, `verse` first. */
  wholeChapter?: boolean;
  /** A chapter named during this reading: a word-for-word verse of it moves the reading there. */
  orChapter?: { bookNumber: number; chapter: number };
}

export interface TranslateItem {
  id: string;
  text: string;
  before: string[];
  after: string[];
  /** A detected/continuing Bible reading to check `text` against — see bible-ref.ts and server/lib/scripture.ts. */
  readingCandidate?: ReadingCandidate;
  /** How to render a spoken reference announcement in English (e.g. "John 3:16"). */
  referenceHint?: string;
  /** A verse of a sung song ("Add lyrics") — translated line by line. */
  lyrics?: boolean;
}

/** Mirrors server/lib/sermon-translate.ts's ScriptureResultInfo. */
export interface ScriptureResult {
  verbatim: boolean;
  readingEnded: boolean;
  paraphrase?: boolean;
  verseStart?: number;
  text?: string;
  reference?: string;
  version?: ScriptureInfo['version'];
  verseEnd?: number;
  /** The verbatim verse came from the other chapter (ReadingCandidate.orChapter). */
  switchedTo?: { bookNumber: number; chapter: number };
}

export interface TranslateResultOk {
  id: string;
  status: 'ok';
  translation: string;
  warnings?: { term: string; expected: string }[];
  scripture?: ScriptureResult;
  /** Back-translation check only — see server/lib/sermon-translate.ts. */
  fidelity?: number;
  lowFidelity?: boolean;
}

export interface TranslateResultError {
  id: string;
  status: 'error';
  error: string;
}

export type TranslateResult = TranslateResultOk | TranslateResultError;

export interface TranslateRequestOptions {
  sourceLanguage: string;
  targetLanguage: string;
  translationProvider: 'openai' | 'claude' | 'ollama';
  model?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  /** Free-text glossary from settings.theologicalGlossary — the v1 fallback, used server-side only when no file glossary is loaded. See server/lib/sermon-prompt.ts. */
  glossary?: string;
  /** File-based glossary selection (server/lib/glossary-store.ts) — basenames, resolved server-side against GLOSSARY_DIR. */
  glossaryCsv?: string;
  disambiguationPrompt?: string;
  bibleVersion?: string;
  deityCapitals?: boolean;
  glossaryWarnings?: boolean;
  sermonContext?: string;
  /** "Today's service" as labelled lines (service-context.ts's serviceContextForPrompt); '' / undefined = none. */
  serviceContext?: string;
  /** The operator's recent hand corrections (segment-store.ts's selectCorrectionExamples) — the translator learns their style from them. */
  examples?: Array<{ source: string; machine?: string; human: string }>;
  /** Translate every result back to Dutch and flag the ones that drift (a second call per segment). */
  backTranslationCheck?: boolean;
  backTranslationThreshold?: number;
  /** Master switch for the Bible-quote pipeline — see CLAUDE.md "Scripture pipeline". */
  scriptureEnabled?: boolean;
  esvApiKey?: string;
  scriptureFallback?: 'kjv' | 'none';
  /** The page's session id, so the server can book the call on this service (usage-meter.ts). */
  serviceId?: string;
  signal?: AbortSignal;
}

// Bounds a batch's server round-trip so a stalled request can never leave
// segments stuck at TRANSLATING forever (see useTranslationQueue.ts's
// runBatch, which dispatches MARK_TRANSLATING before this call and has no
// other mechanism to un-stick it if the fetch itself never settles).
const SERMON_TRANSLATE_TIMEOUT_MS = 30_000;

function timeoutSignal(callerSignal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(SERMON_TRANSLATE_TIMEOUT_MS);
  if (!callerSignal) return timeout;
  return typeof AbortSignal.any === 'function'
    ? AbortSignal.any([timeout, callerSignal])
    : callerSignal; // very old runtime without AbortSignal.any — caller cancellation still works, just without the extra timeout
}

export async function translateItems(items: TranslateItem[], opts: TranslateRequestOptions): Promise<TranslateResult[]> {
  if (items.length === 0) return [];

  const res = await fetch('/api/sermon/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      serviceId: opts.serviceId,
      sourceLanguage: opts.sourceLanguage,
      targetLanguage: opts.targetLanguage,
      translationProvider: opts.translationProvider,
      model: opts.model,
      openaiApiKey: opts.openaiApiKey,
      anthropicApiKey: opts.anthropicApiKey,
      ollamaBaseUrl: opts.ollamaBaseUrl,
      ollamaModel: opts.ollamaModel,
      glossary: opts.glossary,
      glossaryCsv: opts.glossaryCsv,
      disambiguationPrompt: opts.disambiguationPrompt,
      bibleVersion: opts.bibleVersion,
      deityCapitals: opts.deityCapitals,
      glossaryWarnings: opts.glossaryWarnings,
      sermonContext: opts.sermonContext,
      serviceContext: opts.serviceContext || undefined,
      examples: opts.examples && opts.examples.length ? opts.examples : undefined,
      backTranslationCheck: opts.backTranslationCheck || undefined,
      backTranslationThreshold: opts.backTranslationCheck ? opts.backTranslationThreshold : undefined,
      scriptureEnabled: opts.scriptureEnabled,
      esvApiKey: opts.esvApiKey,
      scriptureFallback: opts.scriptureFallback,
      items: items.map(i => ({
        id: i.id, text: i.text, before: i.before, after: i.after,
        readingCandidate: i.readingCandidate, referenceHint: i.referenceHint,
        ...(i.lyrics ? { lyrics: true } : {}),
      })),
    }),
    signal: timeoutSignal(opts.signal),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error || `Sermon translate request failed (${res.status})`);
  }

  const data = await res.json() as { results: TranslateResult[] };
  return data.results;
}
