import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  type SegmentStoreState, type SegmentAction, selectDirtyIds, selectTranslatable, selectContext, hasNoSource, selectCorrectionExamples,
  hasTranslatableWork,
} from '@/lib/sermon/segment-store';
import { hashText } from '@/lib/sermon/segment-model';
import type { PipelineStats } from '@/lib/sermon/pipeline-stats';
import { pickReadingCandidate, type PickedCandidate } from '@/lib/sermon/reading-candidate';
import { FailedRows, type DueRows, type RowView } from '@/lib/sermon/retry-failed';
import { translateItems, type TranslateRequestOptions, type ReadingCandidate } from '@/lib/sermon/translate-client';
import { announcedKeys, passageKey } from '@/lib/sermon/service-context';

export interface TranslationRuntimeConfig extends TranslateRequestOptions {
  stabilityMs: number;
  contextBefore: number;
  contextAfter: number;
  /** Bible passages the operator expects today (service-context.ts's plannedPassages), in order. */
  plannedPassages?: ReadingCandidate[];
}

// Above this many dirty segments, a manual "Refresh all" asks for
// confirmation first — a bulk source edit followed by one Refresh could
// otherwise queue hundreds of translation calls at once (plan §"Risico's",
// point 3). Auto-translate never hits this path since it only ever
// dispatches segments that have individually cleared the stability debounce.
const CONFIRM_ABOVE_DIRTY_COUNT = 50;

/** What a failed row was sent with, to send it the same way again. */
type RetryRequest = Pick<PickedCandidate, 'readingCandidate' | 'referenceHint'>;
/** An automatic retry of failed rows (retry-failed.ts). */
interface Retry { kind: DueRows<RetryRequest>['kind']; requests: Map<string, RetryRequest> }

function rowView(state: SegmentStoreState, inFlight: ReadonlyMap<string, AbortController>, id: string, hash: string): RowView {
  const seg = state.byId[id];
  if (!seg || seg.manualOverride || hashText(seg.sourceText) !== hash) return 'gone';
  if (inFlight.has(id)) return 'busy';
  return seg.status === 'ERROR' ? 'retry' : 'gone';
}

/**
 * Owns the translation call lifecycle: batching, the in-flight staleness
 * guard (via requestHash captured at dispatch time), automatic
 * stability-debounced translation, and manual refresh (all / one).
 *
 * Deliberately reducer-external — this hook only ever dispatches actions
 * into the segment reducer, it never holds segment data of its own, so the
 * reference-stability guarantees in segment-store.ts are untouched by
 * anything in here.
 *
 * A row that failed is retried on its own while auto-translate is on (retry-failed.ts says when). A retry is
 * sent as the first try was and never moves the Bible reading: it is about an earlier moment in the sermon.
 *
 * `stateRef` is owned by the caller (SermonMode.tsx) and kept in sync with
 * `state` during render rather than in an effect, so it can never lag a
 * commit behind — see the header comment there for why that used to matter.
 */
export interface TranslationQueueArgs {
  /** The rendered store state: decides whether the auto-translate tick needs to run at all (see `hasWork`). */
  state: SegmentStoreState;
  /** `settings.sermonAutoTranslate` as a value (the ref below is for the tick body, this one re-arms the effect). */
  autoTranslate: boolean;
  stateRef: React.MutableRefObject<SegmentStoreState>;
  dispatch: React.Dispatch<SegmentAction>;
  configRef: React.MutableRefObject<TranslationRuntimeConfig>;
  autoTranslateRef: React.MutableRefObject<boolean>;
  flushersRef: React.MutableRefObject<Map<string, () => void>>;
  stats?: PipelineStats;
}

export function useTranslationQueue({ state, autoTranslate, stateRef, dispatch, configRef, autoTranslateRef, flushersRef, stats }: TranslationQueueArgs) {
  // Segment ids currently part of an in-flight batch — guards refreshAll/
  // refreshOne/auto-translate against issuing a second provider call for a
  // segment that's already TRANSLATING in another batch (e.g. a manual
  // Refresh firing while auto-translate's poll already picked the same
  // segment up).
  // id -> the controller of the batch it is in.
  const inFlightIdsRef = useRef(new Map<string, AbortController>());
  // Batch-owned AbortControllers, so an unmounted SermonMode (or a fresh
  // recording session) can cancel any still-in-flight translate calls
  // instead of letting them dangle.
  const activeControllersRef = useRef(new Set<AbortController>());
  // Batches the operator stopped by hand (stopAll): their abort is reported as "Stopped", not as a timeout.
  const stoppedSignalsRef = useRef(new WeakSet<AbortSignal>());
  // Batches dropped because the operator asked for a stuck row again: their rows are sent anew, so they report nothing.
  const supersededSignalsRef = useRef(new WeakSet<AbortSignal>());
  // Planned passages (service context) whose reading has already been caught or announced, so each
  // is only waited for once. Forgotten when the operator changes the list.
  const plannedUsedRef = useRef(new Set<string>());
  const plannedSigRef = useRef('');
  const failedRef = useRef(new FailedRows<RetryRequest>());
  // One retry call at a time, so catching up never crowds out the rows being spoken now.
  const retryBusyRef = useRef(false);

  useEffect(() => {
    const controllers = activeControllersRef.current;
    return () => { Array.from(controllers).forEach(c => c.abort()); };
  }, []);

  const runBatchInner = useCallback(async (ids: string[], signal: AbortSignal, retry?: Retry) => {
    // Flush any edit still sitting in a SourceCell's debounce window before
    // reading segment text — otherwise a Refresh triggered right after a
    // keystroke (e.g. Cmd+Enter) would translate the pre-edit text. See
    // SourceCell.tsx's commitPending/flushersRef registration.
    for (const id of ids) flushersRef.current.get(id)?.();
    const snapshot = stateRef.current;
    // The operator's latest hand corrections travel with every batch, so the translator picks up their style as the sermon goes on.
    const cfg = { ...configRef.current, signal, examples: selectCorrectionExamples(snapshot), serviceId: snapshot.sessionId };
    const plannedSig = JSON.stringify(cfg.plannedPassages ?? []);
    if (plannedSig !== plannedSigRef.current) { plannedSigRef.current = plannedSig; plannedUsedRef.current.clear(); }

    // Scripture (spec "Bijbelcitaten"): a segment whose own text resolves a
    // Bible reference (bible-ref.ts) starts a new reading; a segment with no
    // reference of its own inherits the store's ongoing activeReading, if
    // any, as its check candidate — see server/lib/scripture.ts for the
    // verbatim/paraphrase/ended adjudication this feeds into.
    // scriptureOverride (CLEAR_SCRIPTURE) skips detection entirely.
    // A row added by hand (SermonMode's "Add row") has no Dutch yet: nothing to translate, and
    // sending a blank item would only turn the row red.
    const items = ids
      .filter(id => snapshot.byId[id] && !hasNoSource(snapshot.byId[id]))
      .map(id => {
        const seg = snapshot.byId[id];
        const ctx = selectContext(snapshot, id, cfg.contextBefore, cfg.contextAfter);

        const picked: PickedCandidate = retry
          ? { ...retry.requests.get(id), ownRef: false, planned: false }
          : pickReadingCandidate({
            text: seg.sourceText,
            // Song lyrics are never a Bible reading (a song called "Psalm 23" must not start one).
            scriptureOverride: seg.scriptureOverride || !!seg.lyrics,
            activeReading: snapshot.activeReading,
            plannedPassages: cfg.plannedPassages,
            usedPlanned: plannedUsedRef.current,
          });
        const { readingCandidate, referenceHint, ownRef, planned, aside, named } = picked;

        return {
          id, text: seg.sourceText, before: ctx.before, after: ctx.after,
          requestHash: hashText(seg.sourceText), readingCandidate, referenceHint, ownRef, planned, aside, named,
          lyrics: !!seg.lyrics,
        };
      });
    if (items.length === 0) return;

    // A freshly recognized reference starts (or replaces) the active
    // reading immediately — this doesn't wait on the translate call below,
    // since the reading exists in the sermon regardless of whether that
    // call succeeds. If a batch somehow contains more than one new
    // reference, the last one dispatched wins, matching "a fresh reference
    // replaces the previous one" (segment-store.ts's SET_ACTIVE_READING).
    for (const item of items) {
      if (item.ownRef && item.readingCandidate) {
        // Announced: no need to wait for it unannounced.
        for (const key of announcedKeys(item.readingCandidate, cfg.plannedPassages)) plannedUsedRef.current.add(key);
        dispatch({
          type: 'SET_ACTIVE_READING', bookNumber: item.readingCandidate.bookNumber,
          chapter: item.readingCandidate.chapter, verse: item.readingCandidate.verse, wholeChapter: item.readingCandidate.wholeChapter,
        });
      }
      if (item.named) dispatch({ type: 'NOTE_CHAPTER_NAMED', ...item.named });
    }

    // A probe stays quiet (the row keeps showing why it failed); catching up is shown like any translation.
    if (retry?.kind !== 'probe') dispatch({ type: 'MARK_TRANSLATING', ids: items.map(i => i.id) });

    const fail = (item: (typeof items)[number], error: string) => {
      failedRef.current.failed(item.id, item.requestHash, { readingCandidate: item.readingCandidate, referenceHint: item.referenceHint }, Date.now());
      dispatch({ type: 'SET_ERROR', id: item.id, error, requestHash: item.requestHash });
    };

    const callStartedAt = Date.now();
    try {
      const results = await translateItems(
        items.map(({ id, text, before, after, readingCandidate, referenceHint, lyrics }) => ({ id, text, before, after, readingCandidate, referenceHint, ...(lyrics ? { lyrics } : {}) })),
        cfg,
      );
      // A retry that fails again is not a new failure in the service's figures.
      if (stats && (!retry || results.some(r => r.status === 'ok'))) {
        stats.translateOk(Date.now() - callStartedAt);
        for (const r of results) {
          if (r.status === 'error' && !retry) stats.rowError(/rate limit/i.test(r.error), Date.now());
        }
      }
      // Before the failures of this same batch are noted: those must not count as due straight away.
      if (results.some(r => r.status === 'ok' && !r.scripture?.verbatim)) failedRef.current.serviceWorks(Date.now());
      const byId = new Map(results.map(r => [r.id, r]));
      for (const item of items) {
        const result = byId.get(item.id);
        if (!result) {
          fail(item, 'No response for this segment');
          continue;
        }
        if (result.status === 'error') {
          fail(item, result.error);
          continue;
        }

        // isThisStillTheActiveReading guards against a stale-order response
        // clobbering a reading that started later, in a different segment,
        // while this call was in flight — only advance/clear the store's
        // activeReading if it still matches what THIS item was checked
        // against (or this item is the one that started it).
        const current = stateRef.current.activeReading;
        const isThisStillTheActiveReading = !retry && !!item.readingCandidate && (
          item.ownRef ||
          (!!current && current.bookNumber === item.readingCandidate.bookNumber && current.chapter === item.readingCandidate.chapter)
        );

        if (result.scripture?.verbatim && result.scripture.text && result.scripture.reference && result.scripture.version) {
          dispatch({
            type: 'APPLY_SCRIPTURE', id: item.id, text: result.scripture.text,
            reference: result.scripture.reference, version: result.scripture.version, requestHash: item.requestHash,
          });
          const switchedTo = result.scripture.switchedTo;
          if (switchedTo) {
            // The verse is from the chapter named along the way: the reading moves there.
            const moveFrom = !retry && (!current || isThisStillTheActiveReading
              || (current.bookNumber === switchedTo.bookNumber && current.chapter === switchedTo.chapter));
            if (moveFrom && typeof result.scripture.verseEnd === 'number') {
              dispatch({ type: 'SET_ACTIVE_READING', ...switchedTo, verse: result.scripture.verseEnd + 1, matched: true, wholeChapter: true });
            }
            continue;
          }
          // A verbatim hit on a planned passage starts the reading (a paraphrase or a miss against one does not).
          if (item.planned && item.readingCandidate) plannedUsedRef.current.add(passageKey(item.readingCandidate));
          // A planned passage only starts a reading when none has been announced since this item was sent.
          if ((isThisStillTheActiveReading || (item.planned && !current)) && item.readingCandidate && typeof result.scripture.verseEnd === 'number') {
            dispatch({
              type: 'SET_ACTIVE_READING', bookNumber: item.readingCandidate.bookNumber,
              chapter: item.readingCandidate.chapter, verse: result.scripture.verseEnd + 1, matched: true,
              wholeChapter: item.readingCandidate.wholeChapter,
            });
          }
        } else {
          dispatch({
            type: 'APPLY_TRANSLATION', id: item.id, translation: result.translation, requestHash: item.requestHash,
            warnings: result.warnings, fidelity: result.fidelity, lowFidelity: result.lowFidelity,
          });
          if (isThisStillTheActiveReading) {
            // A paraphrase means the passage is really being discussed: mark the
            // reading matched and move it up to where the match began (never
            // past it — the preacher may still be on that verse). An "ended"
            // verdict only drops the reading once it has matched, or after the
            // grace period (an announcement is itself checked against the
            // first verse and never matches it).
            if (result.scripture?.paraphrase && item.readingCandidate) {
              dispatch({
                type: 'SET_ACTIVE_READING', bookNumber: item.readingCandidate.bookNumber, chapter: item.readingCandidate.chapter,
                // With only the chapter known the match may lie before the verse that was tried first.
                verse: item.readingCandidate.wholeChapter
                  ? result.scripture.verseStart ?? item.readingCandidate.verse
                  : Math.max(item.readingCandidate.verse, result.scripture.verseStart ?? 0),
                matched: true, wholeChapter: item.readingCandidate.wholeChapter,
              });
            } else if (result.scripture?.readingEnded && !item.aside) dispatch({ type: 'NOTE_READING_MISS' });
          }
        }
      }
    } catch (err) {
      if (supersededSignalsRef.current.has(signal)) return;
      const message = stoppedSignalsRef.current.has(signal)
        ? 'Stopped — click to translate this row again'
        : err instanceof Error && err.name === 'AbortError'
        ? 'Translation request timed out'
        : err instanceof Error ? err.message : 'Translation request failed';
      // Your own "Stop translating" is not a failure, and is not retried behind your back.
      const stopped = stoppedSignalsRef.current.has(signal);
      if (!stopped && !retry) stats?.translateError(/rate limit|429/i.test(message), Date.now());
      for (const item of items) {
        if (!stopped) { fail(item, message); continue; }
        failedRef.current.forget(item.id);
        dispatch({ type: 'SET_ERROR', id: item.id, error: message, requestHash: item.requestHash });
      }
    }
  }, [dispatch, configRef, stateRef, flushersRef, stats]);

  // Public entry point: dedupes against segments already part of another
  // in-flight batch (a manual Refresh firing while auto-translate's poll
  // already picked the same segment up would otherwise double-call the
  // provider for it), and owns the AbortController for this batch so an
  // unmount can cancel it — see the cleanup effect above.
  const runBatch = useCallback(async (idsIn: string[], retry?: Retry) => {
    const ids = idsIn.filter(id => !inFlightIdsRef.current.has(id));
    if (ids.length === 0) return;
    const controller = new AbortController();
    for (const id of ids) inFlightIdsRef.current.set(id, controller);
    activeControllersRef.current.add(controller);
    try {
      await runBatchInner(ids, controller.signal, retry);
    } finally {
      // Only its own rows: a superseded batch must not release the ones that were sent again.
      for (const id of ids) if (inFlightIdsRef.current.get(id) === controller) inFlightIdsRef.current.delete(id);
      activeControllersRef.current.delete(controller);
    }
  }, [runBatchInner]);

  const refreshAll = useCallback(() => {
    const dirty = selectDirtyIds(stateRef.current);
    if (dirty.length === 0) return;
    if (dirty.length > CONFIRM_ABOVE_DIRTY_COUNT) {
      const ok = window.confirm(`Refresh will re-translate ${dirty.length} segments — continue?`);
      if (!ok) return;
    }
    runBatch(dirty);
  }, [runBatch, stateRef]);

  // Cuts every translate call that is running. The server aborts its model calls when the connection closes
  // (routes.ts), so this really stops the spending; the rows turn red ("Stopped") and are not retried on their own.
  // Rows that failed earlier for another reason still are.
  const stopAll = useCallback(() => {
    for (const c of Array.from(activeControllersRef.current)) {
      stoppedSignalsRef.current.add(c.signal);
      c.abort();
    }
  }, []);

  // On a row that is already being translated this means "that call is stuck": drop it and send its rows again.
  const refreshOne = useCallback((id: string | null) => {
    if (!id) return;
    const running = inFlightIdsRef.current.get(id);
    if (!running) { runBatch([id]); return; }
    const ids = Array.from(inFlightIdsRef.current).filter(([, c]) => c === running).map(([rowId]) => rowId);
    supersededSignalsRef.current.add(running.signal);
    running.abort();
    for (const rowId of ids) inFlightIdsRef.current.delete(rowId);
    runBatch(ids);
  }, [runBatch]);

  // Auto-translate: polls at a fixed cadence, well under the stability
  // debounce (default 1200ms), so a segment is picked up promptly once it
  // clears the debounce. Segments already TRANSLATING are excluded by
  // selectTranslatable, so a slow in-flight batch is never double-queued.
  //
  // The tick only exists while there is something to translate or retry (`hasWork`, from the store state) —
  // an idle page with a clean grid has no timer at all. Any change that makes a row dirty (a new
  // live row, typing) changes the state, which re-arms it.
  const hasWork = useMemo(
    () => hasTranslatableWork(state)
      || failedRef.current.pending((id, hash) => rowView(state, inFlightIdsRef.current, id, hash)),
    [state],
  );
  useEffect(() => {
    if (!autoTranslate || !hasWork) return;
    const interval = setInterval(() => {
      if (!autoTranslateRef.current) return;
      const ids = selectTranslatable(stateRef.current, { stabilityMs: configRef.current.stabilityMs }, Date.now());
      if (ids.length > 0) runBatch(ids);
      if (retryBusyRef.current) return;
      const due = failedRef.current.due(Date.now(), (id, hash) => rowView(stateRef.current, inFlightIdsRef.current, id, hash));
      if (!due) return;
      retryBusyRef.current = true;
      runBatch(due.rows.map(r => r.id), { kind: due.kind, requests: new Map(due.rows.map(r => [r.id, r.request])) })
        .finally(() => { retryBusyRef.current = false; });
    }, 400);
    return () => clearInterval(interval);
  }, [hasWork, autoTranslate, runBatch, autoTranslateRef, configRef, stateRef]);

  return { refreshAll, refreshOne, stopAll };
}
