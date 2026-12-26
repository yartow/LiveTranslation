import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PipelineStats } from '@/lib/sermon/pipeline-stats';
import type { ConfidenceStore } from '@/lib/sermon/confidence-store';
import { ChunkBasedTranscription, RecordingStoppedError, type ArchiveState, type ChunkTranscriptionEvents, type TranscriptionEngine } from '@/lib/chunk-based-transcription';
import { initIngestState, appendChunk, finalizeBuffer, releaseProvisional, tick as ingestTick, ingestIdle, type IngestConfig, type IngestEffect } from '@/lib/sermon/ingest-buffer';
import { canWriteLive, type SegmentAction, type SegmentStoreState } from '@/lib/sermon/segment-store';
import { SERMON_VAD_SILENCE_MS, SERMON_MIN_CHUNK_MS, SERMON_MAX_CHUNK_MS } from '@/lib/sermon/chunk-limits';
import type { SermonTranslationProvider } from '@/hooks/useSettings';
import { ActivityTracker, type ActiveInterval } from '@/lib/sermon/activity';

export interface SermonIngestArgs {
  dispatch: React.Dispatch<SegmentAction>;
  /** Current store state, read synchronously before UPDATE_PROVISIONAL/
   *  COMPLETE_PROVISIONAL to decide whether the target row would refuse the
   *  write (see applyEffects below). */
  stateRef: React.MutableRefObject<SegmentStoreState>;
  ingestConfigRef: React.MutableRefObject<IngestConfig>;
  sourceLanguage: string;
  targetLanguage: string;
  engine: TranscriptionEngine;
  correctionProvider: SermonTranslationProvider;
  /** false = skip the per-chunk LLM correction and use Whisper's text as-is. */
  asrCorrection?: boolean;
  openaiApiKey: string;
  anthropicApiKey: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
  glossary: string;
  /** Leading lines of `glossary` that are today's service (kept first in Whisper's prompt). */
  glossaryPriorityLines?: number;
  debugMode: boolean;
  chunkDurationSecs?: number;
  /** User's configured mic gain (settings.audioNormalizationGain). Sermon
   *  mode used to hardcode this to 1.0 regardless of the setting, which
   *  left a quiet mic under-amplified and more likely to fall under the
   *  speech-presence gate in chunk-based-transcription.ts. */
  normalizationGain?: number;
  /** Settings.rawAudioCapture — see chunk-based-transcription.ts's setRawAudioCapture. */
  rawAudioCapture?: boolean;
  /** Settings.micDeviceId ('' = system default) — see chunk-based-transcription.ts's setInputDeviceId. Read at start(), so a change applies from the next recording. */
  micDeviceId?: string;
  /** Per audio frame while recording (0 while paused) — feeds the level meter. */
  onAudioLevel?: (rms: number, peak?: number) => void;
  /** The microphone stream the recording opened — to show which device is really in use. */
  onStreamReady?: (stream: MediaStream) => void;
  /** "Save recording" as it is when the recording starts; a later change goes through setArchive(). */
  saveRecording?: boolean;
  /** A new recording is starting (before the server is contacted). */
  onSessionStart?: () => void;
  /** The server's answer on whether the recording is being saved, and where. */
  onArchiveState?: (state: ArchiveState) => void;
  /** A stretch of speech could not be transcribed / text came back again. */
  onSpeechLost: (reason: string) => void;
  onSpeechHeard: () => void;
  /** Non-fatal heads-up (e.g. the chosen mic was missing and the default was used). */
  onNotice?: (message: string) => void;
  /** Feeds the audio bar's pipeline-health popover (lib/sermon/pipeline-stats.ts). */
  pipelineStats?: PipelineStats;
  /** Collects the words Whisper was unsure about (MLX engine) for the "check" chips. */
  confidenceStore?: ConfidenceStore;
  /** `stillRecording`: the capture is alive (e.g. one chunk failed, or the socket is reconnecting). */
  onError: (message: string, stillRecording: boolean) => void;
}

const CAP_TICK_MS = 250;
// How much of the already-transcribed text is fed back to Whisper as its
// prompt for the next chunk (server trims further, see buildWhisperPrompt).
const WHISPER_CONTEXT_CHARS = 300;

/**
 * Wires ChunkBasedTranscription (outputMode:'correct-only', VAD chunking,
 * zero overlap — see plan §1/§3) into the ingest-buffer flush state machine
 * and dispatches the resulting segments into the store.
 *
 * Segment ids for live-arriving text are generated HERE, not by the
 * reducer's own counter — see the comment on SegmentAction's APPEND_SEGMENT
 * in segment-store.ts for why: a PROVISIONAL segment's real id must be known
 * synchronously so later UPDATE_PROVISIONAL/COMPLETE_PROVISIONAL calls can
 * target the same row, and React's batching makes peeking the reducer's
 * counter between two dispatches in one tick unsafe.
 */
export function useSermonIngest(args: SermonIngestArgs) {
  // Layout effect, not a passive one: a callback that fires between the commit and the passive
  // effects (an audio frame, a socket message) must already see this render's args.
  const argsRef = useRef(args);
  useLayoutEffect(() => { argsRef.current = args; });

  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  const backendRef = useRef<ChunkBasedTranscription | null>(null);
  const ingestStateRef = useRef(initIngestState());
  const tokenToIdRef = useRef(new Map<string, string>());
  // When the microphone was really recording (pauses left out) — the Stats dialog's "Duration of recording".
  const activityRef = useRef(new ActivityTracker());
  // Folded into every live row id. Rows outlive this hook: the autosave restores them after a reload,
  // and also after a visit to another page of the app, which mounts this page anew. The counters below
  // restart at 0 each time, so without this a restored `live-…-1-0` would collide with the next
  // recording's first row, and APPEND_SEGMENT would refuse it: the words were silently lost.
  const [mountNonce] = useState(() => Date.now().toString(36));
  const liveSeqRef = useRef(0);
  // Bumped on every start() and folded into every live id — this is what
  // stops a stop/restart within the same page load from re-emitting `live-0`
  // and colliding with (silently overwriting) the previous session's rows.
  // See the APPEND_SEGMENT duplicate-id guard in segment-store.ts, which is
  // the defense-in-depth backstop if this ever collides anyway.
  const liveSessionRef = useRef(0);
  const lastChunkIndexRef = useRef(0);
  const recentTextRef = useRef('');

  const approxTiming = useCallback(() => {
    const durationMs = (argsRef.current.chunkDurationSecs ?? 5) * 1000;
    const end = lastChunkIndexRef.current * durationMs + durationMs;
    return { startTime: Math.max(0, end - durationMs), endTime: end };
  }, []);

  const nextLiveId = useCallback(() => `live-${mountNonce}-${liveSessionRef.current}-${liveSeqRef.current++}`, [mountNonce]);

  // If the human has taken over the open provisional row (edited it), hand it
  // over in the ingest buffer too, so the text that row already shows isn't
  // re-sent in a brand-new row. Must run before every evaluation.
  const releaseIfTakenOver = useCallback((now: number) => {
    const token = ingestStateRef.current.provisionalToken;
    if (!token) return;
    const id = tokenToIdRef.current.get(token);
    if (!id) return; // no row was ever bound — applyEffects' missing-row fallback handles it
    if (canWriteLive(argsRef.current.stateRef.current.byId[id])) return;
    tokenToIdRef.current.delete(token);
    ingestStateRef.current = releaseProvisional(ingestStateRef.current, now);
  }, []);

  const applyEffects = useCallback((effects: IngestEffect[], now: number) => {
    const { dispatch, stateRef } = argsRef.current;
    for (const effect of effects) {
      if (effect.type === 'emit') {
        const id = nextLiveId();
        const { startTime, endTime } = approxTiming();
        if (effect.provisional) tokenToIdRef.current.set(effect.token, id);
        dispatch({
          type: 'APPEND_SEGMENT', id, sourceText: effect.text, startTime, endTime,
          approximateTiming: true, status: effect.provisional ? 'PROVISIONAL' : undefined, now,
        });
      } else if (effect.type === 'updateProvisional') {
        const id = tokenToIdRef.current.get(effect.token);
        const seg = id ? stateRef.current.byId[id] : undefined;
        // No row is bound to this token (token-miss): nothing on screen shows
        // this text, so open a row for it. A row the human has taken over is
        // NOT handled here — releaseIfTakenOver() hands it over before every
        // evaluation, and re-sending the full buffer into a new row is what
        // used to duplicate the block.
        if (!id || !seg) {
          const newId = nextLiveId();
          const { startTime, endTime } = approxTiming();
          tokenToIdRef.current.set(effect.token, newId);
          dispatch({
            type: 'APPEND_SEGMENT', id: newId, sourceText: effect.text, startTime, endTime,
            approximateTiming: true, status: 'PROVISIONAL', now,
          });
          continue;
        }
        dispatch({ type: 'UPDATE_PROVISIONAL', id, sourceText: effect.text, endTime: approxTiming().endTime, now });
      } else if (effect.type === 'completeProvisional') {
        const id = tokenToIdRef.current.get(effect.token);
        const seg = id ? stateRef.current.byId[id] : undefined;
        tokenToIdRef.current.delete(effect.token);
        if (!id || !seg) {
          // Same reasoning as above: no row shows this sentence, so append it
          // as its own new segment.
          const newId = nextLiveId();
          const { startTime, endTime } = approxTiming();
          dispatch({
            type: 'APPEND_SEGMENT', id: newId, sourceText: effect.text, startTime, endTime,
            approximateTiming: true, now,
          });
          continue;
        }
        dispatch({ type: 'COMPLETE_PROVISIONAL', id, sourceText: effect.text, endTime: approxTiming().endTime, now });
      }
    }
  }, [approxTiming, nextLiveId]);

  // The cap-flush trigger must fire even when no new audio is arriving
  // (a speaker mid-sentence, or silence) — see plan §3. It only exists while it can matter: armed by
  // start() and by every chunk of text (so also during the drain after Stop), and it disarms itself
  // once nothing is recording and the buffer is empty. An idle page therefore has no 250 ms timer.
  const tickTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const armTick = useCallback(() => {
    if (tickTimerRef.current) return;
    tickTimerRef.current = setInterval(() => {
      const now = Date.now();
      releaseIfTakenOver(now);
      const step = ingestTick(ingestStateRef.current, argsRef.current.ingestConfigRef.current, now);
      ingestStateRef.current = step.state;
      if (step.effects.length > 0) applyEffects(step.effects, now);
      if (!backendRef.current && ingestIdle(ingestStateRef.current) && tickTimerRef.current) {
        clearInterval(tickTimerRef.current);
        tickTimerRef.current = null;
      }
    }, CAP_TICK_MS);
  }, [applyEffects, releaseIfTakenOver]);
  useEffect(() => () => {
    if (tickTimerRef.current) { clearInterval(tickTimerRef.current); tickTimerRef.current = null; }
  }, []);

  const handleCorrected = useCallback((text: string, chunkIndex: number) => {
    if (!text.trim()) return;
    lastChunkIndexRef.current = chunkIndex;
    // Give Whisper the end of what it just produced as the prompt for the next
    // chunk (continuity across the cut). Sermon chunks used to be transcribed
    // cold; only Home.tsx did this.
    recentTextRef.current = (recentTextRef.current + ' ' + text).slice(-WHISPER_CONTEXT_CHARS);
    backendRef.current?.setPreviousTranscript(recentTextRef.current.trim());
    const now = Date.now();
    releaseIfTakenOver(now);
    const step = appendChunk(ingestStateRef.current, text, argsRef.current.ingestConfigRef.current, now);
    ingestStateRef.current = step.state;
    applyEffects(step.effects, now);
    armTick(); // text is buffered now: its block deadline needs watching (also while draining after Stop)
  }, [applyEffects, releaseIfTakenOver, armTick]);


  // End the current block now: whatever is buffered becomes a finished segment
  // (the open row is completed, so it gets translated at once instead of
  // waiting out the idle heuristic in selectTranslatable).
  const finalizeIngest = useCallback(() => {
    const now = Date.now();
    releaseIfTakenOver(now);
    const step = finalizeBuffer(ingestStateRef.current);
    ingestStateRef.current = step.state;
    applyEffects(step.effects, now);
  }, [applyEffects, releaseIfTakenOver]);

  const start = useCallback(async () => {
    const a = argsRef.current;
    a.pipelineStats?.resetPending();
    a.onSessionStart?.();
    setIsProcessing(true);
    setIsPaused(false);
    // A previous session that ended without stop() (e.g. a transport error)
    // may still have an open row — finalize it before the state is reset and
    // its token is forgotten.
    finalizeIngest();
    // Never leave a previous backend running unreferenced: Stop/Pause only reach backendRef, so an
    // orphan would keep capturing and writing rows (it did, after an error reset the toolbar).
    const previous = backendRef.current;
    backendRef.current = null;
    if (previous) previous.stop().catch(() => {});
    ingestStateRef.current = initIngestState();
    tokenToIdRef.current.clear();
    liveSeqRef.current = 0;
    liveSessionRef.current += 1;
    lastChunkIndexRef.current = 0;
    recentTextRef.current = '';

    // Events of an older backend (still draining after stop()) are ignored once a newer start() ran.
    // Not `backendRef.current !== backend`: stop() clears the ref before the drain, whose last words must land.
    const session = liveSessionRef.current;
    const isCurrent = () => liveSessionRef.current === session;
    let backend: ChunkBasedTranscription | null = null;

    const events: ChunkTranscriptionEvents = {
      onReady: () => {},
      // Sermon mode doesn't surface the pre-correction partial as its own UI
      // element — the corrected text (onTranslation, outputMode:'correct-only')
      // is the only thing that becomes a segment.
      onRawTranscript: () => {
        if (!isCurrent()) return;
        argsRef.current.pipelineStats?.speechHeard();
        argsRef.current.onSpeechHeard();
      },
      onTranslation: (original, _translated, chunkIndex, lowWords) => {
        if (!isCurrent()) return;
        argsRef.current.confidenceStore?.add(lowWords);
        handleCorrected(original, chunkIndex);
      },
      onError: (message) => {
        if (!isCurrent()) return;
        // A dropped socket doesn't end the capture (it reconnects): the toolbar
        // must keep showing Stop, or the next Record would start a second recording.
        const stillRecording = !!backend?.active && backendRef.current === backend;
        argsRef.current.onError(message, stillRecording);
        if (stillRecording) return;
        activityRef.current.end(Date.now());
        setIsRecording(false);
        setIsPaused(false);
        setIsProcessing(false);
      },
      // Also while draining after Stop: those last words are lost just the same.
      onChunkError: (message) => {
        if (!isCurrent()) return;
        argsRef.current.pipelineStats?.speechLost(Date.now());
        argsRef.current.onSpeechLost(message);
      },
      onClose: () => {
        if (!isCurrent()) return;
        activityRef.current.end(Date.now());
        setIsRecording(false);
        setIsPaused(false);
      },
      onAudioLevel: (rms, peak) => argsRef.current.onAudioLevel?.(rms, peak),
      onStreamReady: (stream) => argsRef.current.onStreamReady?.(stream),
      onNotice: (message) => argsRef.current.onNotice?.(message),
      onChunkSent: (chunkIndex) => argsRef.current.pipelineStats?.chunkSent(chunkIndex, Date.now()),
      onChunkProgress: (done) => argsRef.current.pipelineStats?.chunkProgress(done, Date.now()),
      onReconnecting: () => argsRef.current.pipelineStats?.reconnecting(),
      onArchiveState: (state) => { if (isCurrent()) argsRef.current.onArchiveState?.(state); },
      onDebug: (message) => { if (argsRef.current.debugMode) console.debug('[sermon-ingest]', message); },
    };

    const created = new ChunkBasedTranscription(events, (a.chunkDurationSecs ?? 5) * 1000);
    backend = created;
    created.setServiceId(a.stateRef.current.sessionId);
    created.setOutputMode('correct-only');
    created.setChunkLimits(SERMON_MIN_CHUNK_MS, SERMON_MAX_CHUNK_MS);
    created.setRawAudioCapture(a.rawAudioCapture ?? true);
    created.setInputDeviceId(a.micDeviceId ?? '');
    backendRef.current = created;
    armTick();

    try {
      await created.start({
        sourceLanguage: a.sourceLanguage,
        targetLanguage: a.targetLanguage,
        detectSpeakers: false, // not meaningful for a single-speaker sermon
        translationProvider: a.asrCorrection === false ? 'none' : a.correctionProvider,
        openaiApiKey: a.openaiApiKey,
        anthropicApiKey: a.anthropicApiKey,
        glossary: a.glossary,
        glossaryPriorityLines: a.glossaryPriorityLines ?? 0,
        sermonContext: '', // sermon mode carries context per-sentence at translate time, not per-chunk
        debugMode: a.debugMode,
        normalizationGain: a.normalizationGain ?? 1.0,
        // Forced to 0: VAD cuts land between words, and overlap-dedupe.ts is the
        // belt-and-braces cleanup (plan §3).
        chunkOverlapMs: 0,
        useVADChunking: true,
        vadSilenceThresholdMs: SERMON_VAD_SILENCE_MS,
        engine: a.engine,
        ollamaBaseUrl: a.ollamaBaseUrl,
        ollamaModel: a.ollamaModel,
        archive: a.saveRecording ?? false,
      });
      activityRef.current.forSession(a.stateRef.current.sessionId);
      activityRef.current.begin(Date.now());
      setIsRecording(true);
    } catch (err) {
      argsRef.current.onError(err instanceof Error ? err.message : 'Could not start recording', false);
      if (backendRef.current === created) backendRef.current = null;
      // The socket (and, with the archive on, the perf monitor) may already be open: close them.
      created.stop().catch(() => {});
    } finally {
      setIsProcessing(false);
    }
  }, [handleCorrected, finalizeIngest, armTick]);

  const stop = useCallback(async () => {
    const backend = backendRef.current;
    backendRef.current = null;
    activityRef.current.end(Date.now());
    setIsRecording(false);
    setIsPaused(false);
    // backend.stop() drains in-flight chunks (up to 20 s), so their text is in the buffer by the time
    // it resolves — only then finalize the last block. Record stays disabled meanwhile (the toolbar
    // disables it while isProcessing): a start() during the drain would bump the session counter and
    // drop those last sentences.
    setIsProcessing(true);
    try {
      if (backend) await backend.stop();
      finalizeIngest();
    } finally {
      setIsProcessing(false);
    }
  }, [finalizeIngest]);

  // Pause keeps the session (mic, socket, open block) alive: the last words are
  // still transcribed and land in the ingest buffer, which flushes them on its
  // normal block deadline — no finalize here, the final chunk hasn't arrived yet.
  const pause = useCallback(() => {
    if (!backendRef.current) return;
    backendRef.current.pause();
    activityRef.current.end(Date.now());
    setIsPaused(true);
  }, []);

  const resume = useCallback(() => {
    if (!backendRef.current) return;
    backendRef.current.resume();
    activityRef.current.begin(Date.now());
    setIsPaused(false);
  }, []);

  // The vocabulary (standing glossary + today's names and terms) can change during a recording:
  // the server takes it from the next chunk on.
  const glossaryArg = args.glossary;
  const glossaryPriorityArg = args.glossaryPriorityLines ?? 0;
  useEffect(() => { backendRef.current?.setGlossary(glossaryArg, glossaryPriorityArg); }, [glossaryArg, glossaryPriorityArg]);

  // Moves the running recording to another microphone ('' = system default); see
  // ChunkBasedTranscription.switchInputDevice. Rejects when not recording or when the
  // device can't be opened — the previous microphone then keeps recording.
  const switchMic = useCallback(async (deviceId: string) => {
    const backend = backendRef.current;
    if (!backend) throw new RecordingStoppedError('Not recording');
    return backend.switchInputDevice(deviceId);
  }, []);

  // "Save recording" switched during a recording (no-op when nothing is recording: start() reads the setting).
  const setArchive = useCallback((on: boolean) => { backendRef.current?.setArchive(on); }, []);

  // Stop any active mic/WebSocket session on unmount (e.g. navigating away
  // from SermonMode mid-recording) — otherwise the backend keeps running
  // with nothing left to dispatch its results into.
  useEffect(() => {
    return () => { backendRef.current?.stop(); };
  }, []);

  // The recording's active periods for this service, read when the Stats dialog opens (nothing re-renders for them).
  const getActivity = useCallback((sessionId: string): { intervals: ActiveInterval[]; seconds: number } => {
    const tracker = activityRef.current;
    if (!tracker.matches(sessionId)) return { intervals: [], seconds: 0 };
    const now = Date.now();
    return { intervals: tracker.intervals(now), seconds: tracker.seconds(now) };
  }, []);

  return { isRecording, isProcessing, isPaused, start, stop, pause, resume, switchMic, setArchive, getActivity };
}
