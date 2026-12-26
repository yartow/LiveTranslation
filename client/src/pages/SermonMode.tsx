import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Header from '@/components/Header';
import SermonToolbar from '@/components/sermon/SermonToolbar';
import AudioBar from '@/components/sermon/AudioBar';
import MicAlertBanner from '@/components/sermon/MicAlertBanner';
import SpeechAlertBanner from '@/components/sermon/SpeechAlertBanner';
import LeaveRecordingDialog from '@/components/sermon/LeaveRecordingDialog';
import { useLeaveRecording } from '@/hooks/useLeaveRecording';
import { speechHeard, speechLost, type SpeechAlert } from '@/lib/sermon/speech-alert';
import RestoreBanner from '@/components/sermon/RestoreBanner';
import ServerDownBanner from '@/components/sermon/ServerDownBanner';
import AddToGlossaryBubble, { type SourceSelection } from '@/components/sermon/AddToGlossaryBubble';
import AddToGlossaryDialog, { type GlossarySaved } from '@/components/sermon/AddToGlossaryDialog';
import SegmentGrid from '@/components/sermon/SegmentGrid';
import SettingsDialog from '@/components/settings/SettingsDialog';
import SummaryDialog from '@/components/sermon/SummaryDialog';
import ServiceContextDialog from '@/components/sermon/ServiceContextDialog';
import ShortcutsDialog from '@/components/sermon/ShortcutsDialog';
import StatsDialog from '@/components/sermon/StatsDialog';
import { buildAnalysisRows } from '@/lib/sermon/stats-client';
import { useToast } from '@/hooks/use-toast';
import { useSettings } from '@/hooks/useSettings';
import { useDevKeyAutofill } from '@/hooks/useDevKeyAutofill';
import { nextSegmentId, selectDirtyIds, hasNoSource } from '@/lib/sermon/segment-store';
import { ToastAction } from '@/components/ui/toast';
import { focusSegmentCell, type CellKind } from '@/lib/sermon/focus-cell';
import { glossaryWithServiceParts } from '@/lib/sermon/service-context';
import type { EditSuggestion } from '@/lib/sermon/edit-suggestions';
import { RecordingStoppedError } from '@/lib/chunk-based-transcription';
import { useTranslationQueue } from '@/hooks/useTranslationQueue';
import { useSermonIngest } from '@/hooks/useSermonIngest';
import { useListenerBroadcast } from '@/hooks/useListenerBroadcast';
import { buildListenerConfig, LISTENER_LANGUAGE_INFO, type ListenerLang } from '@/lib/listener-languages';
import { useMicDevices } from '@/hooks/useMicDevices';
import { useEditArchive, useSaveRecordingSwitch, useTranscriptSnapshots } from '@/hooks/useSessionArchive';
import { ARCHIVE_PROBLEM_TEXT } from '@/lib/sermon/archive-problem';
import { useSegmentStore } from '@/hooks/useSegmentStore';
import { useSermonRuntimeConfig } from '@/hooks/useSermonRuntimeConfig';
import { useMicFailover, type IngestControls } from '@/hooks/useMicFailover';
import { useAutosaveRestore } from '@/hooks/useAutosaveRestore';
import { useRefreshHotkeys } from '@/hooks/useRefreshHotkeys';
import { useLayoutHotkeys } from '@/hooks/useLayoutHotkeys';
import { useActionHotkeys } from '@/hooks/useActionHotkeys';
import { useLatest } from '@/hooks/useLatest';
import { stepTextSize, toggleColumn } from '@/lib/sermon/layout';
import { useEditSuggestions } from '@/hooks/useEditSuggestions';
import { useTranscriptSave } from '@/hooks/useTranscriptSave';
import { useLyricsInsert } from '@/hooks/useLyricsInsert';
import { useServiceRecord } from '@/hooks/useServiceRecord';
import { LevelStore } from '@/lib/sermon/audio-level';
import { PipelineStats } from '@/lib/sermon/pipeline-stats';
import { ConfidenceStore } from '@/lib/sermon/confidence-store';
import { isMacPlatform } from '@/lib/platform';
import { ChevronDown } from 'lucide-react';
import { replacePhrase } from '@/lib/sermon/glossary-fix';

// Sermon mode is its own page/route ("/", see App.tsx) rather than a mode of
// Home.tsx — Home's TranscriptionSegment model is chunk-level, id-less, and
// flattened to one element by every correction path, so it can't carry the
// per-sentence identity this feature depends on. See the plan doc for the
// full rationale. This does mean recording/audio-level plumbing is
// duplicated rather than shared with Home.tsx — accepted as known debt for v1.
//
// The page wires the pieces together; each concern lives in its own hook:
// useSegmentStore (state + applyAction), useSermonRuntimeConfig (settings ->
// refs), useSermonIngest (recording), useTranslationQueue, useMicFailover,
// useAutosaveRestore, useSessionArchive (edit log + transcript snapshots).

export default function SermonMode() {
  const { settings, updateSettings } = useSettings();
  useDevKeyAutofill(settings, updateSettings);
  const { toast } = useToast();

  const archive = useEditArchive();
  const { state, stateRef, applyAction } = useSegmentStore(archive);

  // Registry of per-segment "flush the pending debounced source edit now"
  // callbacks, populated by SourceCell. A manual Refresh (button or hotkey)
  // calls these before reading segment text — see useTranslationQueue.ts.
  const flushersRef = useRef(new Map<string, () => void>());

  const activeSegmentIdRef = useRef<string | null>(null);
  const [isDark, setIsDark] = useState(true);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const { autoTranslateRef, translationConfigRef, ingestConfigRef } = useSermonRuntimeConfig(settings);

  // Pipeline health (the audio bar's popover): chunk delays from the recorder, call times from the translator.
  const [pipelineStats] = useState(() => new PipelineStats());
  // Words Whisper was unsure about (MLX engine) -> "check" chips under the Dutch cells.
  const [confidenceStore] = useState(() => new ConfidenceStore());
  const { refreshAll, refreshOne, stopAll } = useTranslationQueue({
    state, autoTranslate: settings.sermonAutoTranslate,
    stateRef, dispatch: applyAction, configRef: translationConfigRef, autoTranslateRef, flushersRef, stats: pipelineStats,
  });

  // Listener mode (CLAUDE.md "Listener mode") — pushes finished translations
  // to any connected phones. Reads `state` directly (not stateRef) so it
  // re-runs its diff on every render, same as the dirtyCount useMemo below.
  // The "send to listeners" switch. Session-only on purpose (not a setting): it
  // starts on at every page load so it can't stay off by accident into the next service.
  const [listenersEnabled, setListenersEnabled] = useState(true);
  // Which extra languages phones may pick (Settings › Listeners) and how each is translated; the hub does the
  // translating, from the English published above.
  const listenerConfig = useMemo(
    () => ({
      ...buildListenerConfig(
        settings.listenerLanguages,
        { baseUrl: settings.ollamaBaseUrl, model: settings.ollamaModel },
        settings.sermonGlossaryEnabled ? settings.sermonGlossaryCsv : '',
      ),
      // Which service the phones' translations are booked on (the hub only reads it; see usage-meter.ts).
      serviceId: state.sessionId,
    }),
    [state.sessionId, settings.listenerLanguages, settings.ollamaBaseUrl, settings.ollamaModel, settings.sermonGlossaryEnabled, settings.sermonGlossaryCsv],
  );
  const { listenerCount, listenersByLang, translationErrors, serverReachable } = useListenerBroadcast(stateRef, state, listenersEnabled, listenerConfig);
  // Say so when a listener language stops translating (bad key, rate limit) — the phones fall back to English.
  const reportedErrorsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    // One message for all of them: only one toast is on screen at a time.
    const failing = Object.keys(translationErrors);
    if (failing.some(lang => reportedErrorsRef.current[lang] !== translationErrors[lang])) {
      const name = (lang: string) => LISTENER_LANGUAGE_INFO[lang as ListenerLang]?.name ?? lang;
      const names = failing.map(name);
      const reasons = Array.from(new Set(failing.map(lang => translationErrors[lang])));
      toast({
        title: `${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]} translation for listeners failed`,
        description: `${reasons.length === 1 ? reasons[0] : failing.map(lang => `${name(lang)}: ${translationErrors[lang]}`).join('; ')}. Those phones show the English line until it works again.`,
        variant: 'destructive',
      });
    }
    reportedErrorsRef.current = { ...translationErrors };
  }, [translationErrors, toast]);

  // Audio bar: which mic is in use and how loud it is. The level store is an
  // external store so ~10 audio frames a second only re-render the meter.
  const [levelStore] = useState(() => new LevelStore());
  const mic = useMicDevices();

  // useMicFailover must come first (useSermonIngest needs its onStreamReady) yet needs what
  // useSermonIngest returns (isRecording, switchMic), hence this ref, filled in just below.
  const ingestRef = useRef<IngestControls>({
    isRecording: false,
    switchMic: () => Promise.reject(new RecordingStoppedError('Not recording')),
  });
  const { micAlert, clearMicAlert, onStreamReady, handleChangeMic, handleSettingsUpdate } = useMicFailover({
    savedMicDeviceId: settings.micDeviceId,
    updateSettings,
    mic,
    ingestRef,
  });

  const [speechAlert, setSpeechAlert] = useState<SpeechAlert | null>(null);
  const serviceGlossary = useMemo(
    () => glossaryWithServiceParts(settings.theologicalGlossary, settings.sermonServiceContext),
    [settings.theologicalGlossary, settings.sermonServiceContext],
  );
  const { isRecording, isProcessing, isPaused, start, stop, pause, resume, switchMic, setArchive, getActivity } = useSermonIngest({
    dispatch: applyAction,
    stateRef,
    ingestConfigRef,
    sourceLanguage: settings.sermonSourceLanguage,
    targetLanguage: settings.sermonTargetLanguage,
    engine: settings.transcriptionProvider === 'mlx' ? 'mlx' : 'openai',
    correctionProvider: settings.sermonCorrectionProvider,
    asrCorrection: settings.sermonAsrCorrection,
    openaiApiKey: settings.openaiApiKey,
    anthropicApiKey: settings.anthropicApiKey,
    ollamaBaseUrl: settings.ollamaBaseUrl,
    ollamaModel: settings.ollamaModel,
    glossary: serviceGlossary.glossary,
    glossaryPriorityLines: serviceGlossary.priorityLines,
    debugMode: settings.debugMode,
    normalizationGain: settings.audioNormalizationGain,
    rawAudioCapture: settings.rawAudioCapture,
    micDeviceId: settings.micDeviceId,
    onAudioLevel: (rms, peak) => levelStore.push(rms, peak),
    pipelineStats,
    confidenceStore,
    onStreamReady,
    saveRecording: settings.sermonSaveRecording,
    onArchiveState: archive.onArchiveState,
    onSessionStart: archive.beginRecording,
    onSpeechLost: (reason) => setSpeechAlert(a => speechLost(a, reason, Date.now())),
    onSpeechHeard: () => setSpeechAlert(speechHeard),
    onNotice: (message) => toast({ title: 'Microphone', description: message }),
    onError: (message, stillRecording) => toast({
      title: stillRecording ? 'Transcription problem, still recording' : 'Recording error',
      description: message,
      variant: 'destructive',
    }),
  });
  useLayoutEffect(() => { ingestRef.current = { isRecording, switchMic }; });
  const leaveRecording = useLeaveRecording({ isRecording, isProcessing, stop });

  // "Add row" / Return in the last row: an empty row to type into by hand, for when nothing comes
  // in from the microphone. If the last row is still blank, go there instead of stacking blank rows.
  const pendingFocusRef = useRef<{ id: string; cell: CellKind } | null>(null);
  const handleAddRow = useCallback((cell: CellKind = 'target') => {
    const s = stateRef.current;
    const last = s.ids.length ? s.byId[s.ids[s.ids.length - 1]] : undefined;
    if (last && !last.lyrics && !last.sourceText.trim() && !last.translatedText.trim()) {
      focusSegmentCell(last.id, cell);
      return;
    }
    const id = nextSegmentId(s);
    const t = last?.endTime ?? 0;
    pendingFocusRef.current = { id, cell };
    applyAction({ type: 'APPEND_SEGMENT', id, sourceText: '', startTime: t, endTime: t, approximateTiming: true, now: Date.now() });
  }, [applyAction, stateRef]);

  // No signal while stopped or paused: clear the meter and the "recording from" label.
  useEffect(() => {
    if (!isRecording || isPaused) levelStore.reset();
    if (!isRecording) mic.clearActive();
  }, [isRecording, isPaused, levelStore, mic.clearActive]);

  // The recording applies the gain it started with (useSermonIngest reads it once), so the level verdict
  // and the gain chip follow that value and ignore edits made during the recording.
  const [gainInUse, setGainInUse] = useState(settings.audioNormalizationGain);
  useEffect(() => {
    if (isRecording) return;
    setGainInUse(settings.audioNormalizationGain);
    levelStore.setGain(settings.audioNormalizationGain);
  }, [isRecording, settings.audioNormalizationGain, levelStore]);

  // Session archive ("Save recording"): a transcript snapshot every minute while recording.
  const postTranscriptSnapshot = useTranscriptSnapshots(stateRef, isRecording, archive);
  useSaveRecordingSwitch(settings.sermonSaveRecording, setArchive, postTranscriptSnapshot, archive);
  // Saving was asked for and is not happening: the toolbar shows it, and this says why.
  useEffect(() => {
    if (!archive.problem) return;
    toast({ title: 'The recording is NOT being saved', description: ARCHIVE_PROBLEM_TEXT[archive.problem], variant: 'destructive' });
  }, [archive.problem, toast]);
  // The English as markdown on this machine (data/transcripts/), saved on Stop — see useTranscriptSave.ts.
  const { saveNow: saveTranscriptMarkdown, saveForSummary } = useTranscriptSave({
    state, stateRef, isRecording, serviceContext: settings.sermonServiceContext, toast, savedRecordingRef: archive.savedDirRef,
  });
  // The service's measured record (Actions → Stats). The mic's label is cleared on Stop, so the last one is kept.
  const lastMicRef = useRef('');
  if (mic.activeLabel) lastMicRef.current = mic.activeLabel;
  useEffect(() => { if (micAlert) pipelineStats.micFailover(); }, [micAlert, pipelineStats]);
  const providerModel = (p: 'openai' | 'claude' | 'ollama') =>
    p === 'openai' ? `openai ${settings.sermonModel}` : p === 'ollama' ? `ollama ${settings.ollamaModel}` : 'claude';
  useServiceRecord({
    state, stateRef, isRecording, getActivity, pipelineStats, serviceContext: settings.sermonServiceContext,
    settingsUsed: {
      speechEngine: settings.transcriptionProvider === 'mlx' ? 'mlx' : 'openai',
      speechCorrection: settings.sermonAsrCorrection ? settings.sermonCorrectionProvider : 'off',
      translator: providerModel(settings.sermonTranslationProvider),
      glossary: settings.sermonGlossaryEnabled ? settings.sermonGlossaryCsv : 'off',
      microphone: lastMicRef.current,
      gain: gainInUse,
      blockSeconds: settings.sermonMaxLatencySecs,
    },
  });
  // "Summary": the sermon in a saved transcript — see SummaryDialog.tsx.
  const [summaryOpen, setSummaryOpen] = useState(false);
  // "Add lyrics": a song from AllSongs pasted into a row — see useLyricsInsert.ts.
  const { addLyricsRow, onLyricsLink } = useLyricsInsert({ stateRef, dispatch: applyAction, pendingFocusRef, toast });

  // "Add to glossary": highlighted words in a source cell -> floating bubble -> dialog.
  const [selection, setSelection] = useState<SourceSelection | null>(null);
  const [glossarySelection, setGlossarySelection] = useState<SourceSelection | null>(null);
  const handleSelectText = useCallback((sel: SourceSelection | null) => setSelection(sel), []);
  const dismissBubble = useCallback(() => setSelection(null), []);

  // Suggestions: words corrected by hand (asrText vs sourceText), never again once dismissed or added.
  const { suggestions, dismissSuggestion } = useEditSuggestions(state);
  const [suggestionBeingAdded, setSuggestionBeingAdded] = useState<EditSuggestion | null>(null);
  // The dialog takes a row selection; a suggestion has no row, so it gets an empty segmentId.
  // Memoized: the dialog resets its form whenever this object changes, and the page re-renders on every store update.
  const suggestionSelection = useMemo<SourceSelection | null>(() => (suggestionBeingAdded
    ? { segmentId: '', start: 0, end: 0, text: suggestionBeingAdded.heard, x: 0, y: 0 }
    : null), [suggestionBeingAdded]);

  const handleGlossarySaved = useCallback((r: GlossarySaved) => {
    setGlossarySelection(null);
    if (suggestionBeingAdded) { dismissSuggestion(suggestionBeingAdded.key); setSuggestionBeingAdded(null); }
    let rowNote = '';
    if (r.fixRow) {
      const { segmentId, start } = r.selection;
      // Commit anything typed in the last moments before reading the row's text.
      flushersRef.current.get(segmentId)?.();
      const seg = stateRef.current.byId[segmentId];
      // The phrase as finally typed (it may be narrower than the highlight); live updates may have moved it, so take the closest match.
      const fixed = seg ? replacePhrase(seg.sourceText, r.heard || r.selection.text, r.dutch, start) : null;
      if (seg && fixed !== null) {
        applyAction({ type: 'REPLACE_SOURCE', id: segmentId, sourceText: fixed, now: Date.now() });
        rowNote = ' This row was corrected.';
      } else {
        rowNote = ' The row had changed, so it was left as it is.';
      }
    }
    const drafted = r.languageTerms ? Object.values(r.languageTerms).join(' · ') : '';
    const termNote = drafted
      ? ` AI draft for the phones: ${drafted} (check it later in Settings → Glossary).`
      : r.languageDraftError ? ` Hindi/Tamil/Chinese terms could not be drafted: ${r.languageDraftError}` : '';
    toast({
      title: 'Added to glossary',
      description: (r.correctionAdded ? 'New transcripts are corrected automatically.' : 'Saved.') + rowNote + termNote,
    });
  }, [applyAction, toast, suggestionBeingAdded, dismissSuggestion, stateRef]);

  // Not the row still being spoken, nor rows being translated right now: nothing there for the operator to do.
  const dirtyCount = useMemo(
    () => selectDirtyIds(state).filter(id => !['PROVISIONAL', 'TRANSLATING'].includes(state.byId[id].status)).length,
    [state],
  );
  const translatingCount = useMemo(() => state.ids.filter(id => state.byId[id].status === 'TRANSLATING').length, [state]);

  const { restoreOffer, handleRestore, handleDiscardRestore } = useAutosaveRestore(state, stateRef, applyAction);

  // Refreshing a row written by hand would throw the answer away (the hand-written text wins), so ask first.
  const refreshRow = useCallback((id: string | null) => {
    const seg = id ? stateRef.current.byId[id] : undefined;
    if (!seg?.manualOverride) { refreshOne(id); return; }
    if (hasNoSource(seg)) return;
    toast({
      title: 'This translation is your own',
      description: 'Replace it with a new translation of the Dutch?',
      action: (
        <ToastAction altText="Replace my translation" data-testid="button-replace-translation" onClick={() => { applyAction({ type: 'RELEASE_TARGET', id: seg.id }); refreshOne(seg.id); }}>
          Replace
        </ToastAction>
      ),
    });
  }, [refreshOne, stateRef, toast, applyAction]);
  useRefreshHotkeys(refreshAll, refreshRow, activeSegmentIdRef);

  // Layout switches. The header collapse is session-only on purpose (a service must never start
  // with Record hidden); text size and the hidden column are settings and persist.
  const [headerCollapsed, setHeaderCollapsed] = useState(false);
  const settingsRef = useLatest(settings);
  const changeTextSize = useCallback((direction: 1 | -1) => {
    updateSettings({ sermonTextSize: stepTextSize(settingsRef.current.sermonTextSize, direction) });
  }, [updateSettings, settingsRef]);
  const toggleSermonColumn = useCallback((which: 'source' | 'target') => {
    updateSettings({ sermonCollapsedColumn: toggleColumn(settingsRef.current.sermonCollapsedColumn, which) });
  }, [updateSettings, settingsRef]);
  useLayoutHotkeys({
    onTextBigger: useCallback(() => changeTextSize(1), [changeTextSize]),
    onTextSmaller: useCallback(() => changeTextSize(-1), [changeTextSize]),
    onToggleSource: useCallback(() => toggleSermonColumn('source'), [toggleSermonColumn]),
    onToggleTarget: useCallback(() => toggleSermonColumn('target'), [toggleSermonColumn]),
    onToggleHeader: useCallback(() => setHeaderCollapsed(c => !c), []),
  });

  // Ctrl+Alt+N/L/T/B/S/P and "?" (hotkeys.ts, shortcuts.ts). Each switch says its new state in a toast, because
  // a shortcut gives no other feedback when the toolbar is collapsed.
  const [serviceOpen, setServiceOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Actions → Stats / Analyse service (StatsDialog.tsx).
  const [statsOpen, setStatsOpen] = useState(false);
  const [analyseOnOpen, setAnalyseOnOpen] = useState(false);
  const getAnalysisRows = useCallback(() => buildAnalysisRows(stateRef.current), [stateRef]);
  const listenersEnabledRef = useLatest(listenersEnabled);
  const isRecordingRef = useLatest(isRecording);
  const isPausedRef = useLatest(isPaused);
  const archiveForcedRef = useLatest(archive.forced);
  const followRef = useRef<(() => void) | null>(null);
  const actionHandlers = useMemo(() => ({
    followLive: () => followRef.current?.(),
    addRow: () => handleAddRow('target'),
    addLyrics: addLyricsRow,
    toggleAutoTranslate: () => {
      const next = !settingsRef.current.sermonAutoTranslate;
      updateSettings({ sermonAutoTranslate: next });
      toast({ title: next ? 'Auto-translate on' : 'Auto-translate off' });
    },
    toggleListeners: () => {
      const next = !listenersEnabledRef.current;
      setListenersEnabled(next);
      toast({ title: next ? 'Sending to listeners' : 'Listeners paused' });
    },
    toggleSaveRecording: () => {
      if (archiveForcedRef.current) { toast({ title: 'Saving is always on', description: 'The server was started with dev:record.' }); return; }
      const next = !settingsRef.current.sermonSaveRecording;
      updateSettings({ sermonSaveRecording: next });
      toast({ title: next ? 'Saving the recording' : 'Not saving the recording' });
    },
    togglePause: () => {
      if (!isRecordingRef.current) { toast({ title: 'Not recording', description: 'Pause works while a recording is running.' }); return; }
      if (isPausedRef.current) { resume(); toast({ title: 'Recording resumed' }); } else { pause(); toast({ title: 'Recording paused' }); }
    },
  }), [handleAddRow, addLyricsRow, settingsRef, updateSettings, toast, listenersEnabledRef, isRecordingRef, isPausedRef, archiveForcedRef, pause, resume]);
  const showShortcuts = useCallback(() => setShortcutsOpen(true), []);
  useActionHotkeys({ actions: actionHandlers, onShowShortcuts: showShortcuts });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  return (
    // h-dvh = the visible height; the grid keeps its own bottom padding for the last line and the pill.
    <div className="flex flex-col h-dvh bg-background">
      {/* Header block: top bar + toolbar + audio bar collapse together (Ctrl+3). The restore banner, the red
          mic alert and the toasts are deliberately OUTSIDE it, so they can never be hidden with it. */}
      <div className="shrink-0">
        <div
          className={'grid transition-[grid-template-rows] duration-200 motion-reduce:transition-none ' + (headerCollapsed ? 'grid-rows-[0fr]' : 'grid-rows-[1fr]')}
        >
          <div
            className="min-h-0 overflow-hidden"
            aria-hidden={headerCollapsed}
            {...(headerCollapsed ? ({ inert: '' } as Record<string, string>) : {})}
            data-testid="header-block"
          >
          <Header recordingState={isRecording ? (isPaused ? 'paused' : 'recording') : 'idle'} isDark={isDark} onThemeToggle={() => setIsDark(d => !d)} onSettingsOpen={() => setIsSettingsOpen(true)} onCollapse={() => setHeaderCollapsed(true)} collapseHint="Ctrl+3" />
          <SermonToolbar
            isRecording={isRecording}
            isProcessing={isProcessing}
            isPaused={isPaused}
            onTogglePause={isPaused ? resume : pause}
            onToggleRecording={() => {
              if (isRecording) {
                stop().catch((err) => toast({ title: 'Recording error', description: err instanceof Error ? err.message : 'Could not stop recording', variant: 'destructive' }));
              } else {
                start();
              }
            }}
            dirtyCount={dirtyCount}
            onRefreshAll={refreshAll}
            onAddRow={() => handleAddRow('target')}
            onSaveMarkdown={saveTranscriptMarkdown}
            onSummary={() => setSummaryOpen(true)}
            onAddLyrics={addLyricsRow}
            autoTranslate={settings.sermonAutoTranslate}
            onToggleAutoTranslate={(v) => updateSettings({ sermonAutoTranslate: v })}
            maxLatencySecs={settings.sermonMaxLatencySecs}
            onChangeMaxLatencySecs={(v) => updateSettings({ sermonMaxLatencySecs: v })}
            saveRecording={settings.sermonSaveRecording || archive.forced}
            saveRecordingForced={archive.forced}
            saveRecordingProblem={archive.problem ? ARCHIVE_PROBLEM_TEXT[archive.problem] : null}
            onToggleSaveRecording={() => updateSettings({ sermonSaveRecording: !settings.sermonSaveRecording })}
            listenerCount={listenerCount}
            listenersByLang={listenersByLang}
            listenersEnabled={listenersEnabled}
            onToggleListeners={() => setListenersEnabled(v => !v)}
            serviceContext={settings.sermonServiceContext}
            onOpenService={() => setServiceOpen(true)}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onOpenStats={() => { setAnalyseOnOpen(false); setStatsOpen(true); }}
            onAnalyseService={() => { setAnalyseOnOpen(true); setStatsOpen(true); }}
            suggestions={suggestions}
            onAddSuggestion={setSuggestionBeingAdded}
            onDismissSuggestion={(s) => dismissSuggestion(s.key)}
            isMac={isMacPlatform}
            textSize={settings.sermonTextSize}
            onChangeTextSize={changeTextSize}
          />
          <AudioBar
            levelStore={levelStore}
            pipelineStats={pipelineStats}
            isRecording={isRecording}
            isPaused={isPaused}
            micDeviceId={settings.micDeviceId}
            onChangeMicDeviceId={handleChangeMic}
            devices={mic.devices}
            defaultLabel={mic.defaultLabel}
            hasLabels={mic.hasLabels}
            activeLabel={mic.activeLabel}
            gain={gainInUse}
          />
          </div>
        </div>
        {headerCollapsed && (
          <div className="flex items-center justify-center gap-2 h-5 border-b border-border bg-background" data-testid="header-strip">
            <button
              type="button"
              onClick={() => setHeaderCollapsed(false)}
              className="flex items-center gap-1.5 px-3 text-[11px] leading-none text-muted-foreground hover:text-foreground"
              aria-label="Expand the header"
              title="Expand the header (Ctrl+3)"
              data-testid="button-expand-header"
            >
              {isRecording && (
                <span
                  className={'inline-block w-2 h-2 rounded-full ' + (isPaused ? 'bg-muted-foreground' : 'bg-red-600 animate-pulse motion-reduce:animate-none')}
                  role="img"
                  aria-label={isPaused ? 'Recording paused' : 'Recording'}
                  data-testid="recording-dot"
                />
              )}
              {isRecording ? (isPaused ? 'Paused' : 'Recording') : 'Header'}
              <ChevronDown className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
      {!serverReachable && <ServerDownBanner canStart={import.meta.env.PROD} />}
      {restoreOffer && (
        <RestoreBanner rows={restoreOffer.rows} savedAt={restoreOffer.savedAt} hasCurrentRows={state.ids.length > 0} onRestore={handleRestore} onDiscard={handleDiscardRestore} />
      )}
      {micAlert && (
        <MicAlertBanner
          alert={micAlert}
          canSwitchBack={isRecording && !!micAlert.fromDeviceId && mic.devices.some(d => d.deviceId === micAlert.fromDeviceId)}
          onSwitchBack={() => { handleChangeMic(micAlert.fromDeviceId).then(ok => { if (ok) clearMicAlert(); }); }}
          onAcknowledge={clearMicAlert}
        />
      )}
      {speechAlert && <SpeechAlertBanner alert={speechAlert} isRecording={isRecording} onAcknowledge={() => setSpeechAlert(null)} />}
      <SegmentGrid
        state={state}
        dispatch={applyAction}
        activeSegmentIdRef={activeSegmentIdRef}
        onRefreshOne={refreshRow}
        translatingCount={translatingCount}
        onStopTranslating={stopAll}
        flushersRef={flushersRef}
        onSelectText={handleSelectText}
        onAddRow={handleAddRow}
        pendingFocusRef={pendingFocusRef}
        confidenceStore={confidenceStore}
        onLyricsLink={onLyricsLink}
        textSize={settings.sermonTextSize}
        collapsed={settings.sermonCollapsedColumn}
        onToggleColumn={toggleSermonColumn}
        followRef={followRef}
      />
      {selection && !glossarySelection && (
        <AddToGlossaryBubble
          selection={selection}
          onAdd={() => { setGlossarySelection(selection); setSelection(null); }}
          onDismiss={dismissBubble}
        />
      )}
      <ServiceContextDialog
        open={serviceOpen}
        onOpenChange={setServiceOpen}
        value={settings.sermonServiceContext}
        onChange={(next) => updateSettings({ sermonServiceContext: next })}
      />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <LeaveRecordingDialog
        open={leaveRecording.leaveAsked}
        isRecording={isRecording}
        leaving={leaveRecording.leaving}
        unsaved={!!restoreOffer}
        onStay={leaveRecording.stay}
        onLeave={leaveRecording.leave}
      />
      <StatsDialog
        open={statsOpen}
        onOpenChange={setStatsOpen}
        sessionId={state.sessionId}
        getActivity={getActivity}
        getRows={getAnalysisRows}
        serviceContext={settings.sermonServiceContext}
        analyseOnOpen={analyseOnOpen}
        onAnalyseStarted={() => setAnalyseOnOpen(false)}
        modelSettings={{
          translationProvider: settings.sermonTranslationProvider,
          model: settings.sermonModel,
          openaiApiKey: settings.openaiApiKey,
          anthropicApiKey: settings.anthropicApiKey,
          ollamaBaseUrl: settings.ollamaBaseUrl,
          ollamaModel: settings.ollamaModel,
        }}
      />
      <SummaryDialog
        open={summaryOpen}
        onOpenChange={setSummaryOpen}
        saveCurrent={saveForSummary}
        modelSettings={{
          serviceId: state.sessionId,
          translationProvider: settings.sermonTranslationProvider,
          model: settings.sermonModel,
          openaiApiKey: settings.openaiApiKey,
          anthropicApiKey: settings.anthropicApiKey,
          ollamaBaseUrl: settings.ollamaBaseUrl,
          ollamaModel: settings.ollamaModel,
        }}
      />

      <AddToGlossaryDialog
        selection={glossarySelection ?? suggestionSelection}
        glossaryCsv={settings.sermonGlossaryCsv}
        suggestedDutch={suggestionBeingAdded?.correct}
        onClose={() => { setGlossarySelection(null); setSuggestionBeingAdded(null); }}
        onSaved={handleGlossarySaved}
      />
      <SettingsDialog
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onUpdate={handleSettingsUpdate}
        mode="sermon"
        isRecording={isRecording}
      />
    </div>
  );
}
