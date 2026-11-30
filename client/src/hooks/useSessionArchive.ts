import { useCallback, useEffect, useRef, useState } from 'react';
import { createEditLog } from '@/lib/sermon/edit-log';
import { installClientLog } from '@/lib/client-log';
import type { ArchiveProblem, ArchiveState } from '@/lib/chunk-based-transcription';
import { useLatest } from './useLatest';
import type { SegmentStoreState } from '@/lib/sermon/segment-store';

/**
 * Session archive, sermon-mode side (the server records one while "Save recording"
 * is on, or always with ASR_DEBUG_DIR — see server/lib/chunk-transcription.ts).
 * Nothing is sent unless the server says the archive is on.
 *
 * Split up because the segment store needs the edit log before the
 * recording state (which the snapshots depend on) exists.
 */

/** The operator's edits batched to <session>/edits.jsonl, plus browser errors to client-errors.jsonl. */
/** Whether the server saves every recording regardless of the switch (npm run dev:record). */
export function useArchiveForced(): boolean {
  const [forced, setForced] = useState(false);
  useEffect(() => {
    fetch('/api/asr-debug/status').then(r => r.json()).then(j => setForced(!!j.forced)).catch(() => {});
  }, []);
  return forced;
}

export function useEditArchive() {
  // Whether this page's own recording is being saved — only the server's answers to it set this, so a
  // freshly loaded page never posts into an earlier page's folder.
  const archiveActiveRef = useRef(false);
  const serverForced = useArchiveForced();
  const [answeredForced, setAnsweredForced] = useState(false);
  const forced = serverForced || answeredForced;
  // Why the recording is not being saved although it should be.
  const [problem, setProblem] = useState<ArchiveProblem | null>(null);
  const clearProblem = useCallback(() => setProblem(null), []);
  // The folder this recording was saved to, if it was at any point — named in the toast after Stop.
  const savedDirRef = useRef<string | null>(null);
  const onArchiveState = useCallback((state: ArchiveState) => {
    archiveActiveRef.current = state.archive;
    if (state.archive && state.dir) savedDirRef.current = state.dir;
    setAnsweredForced(state.forced);
    setProblem(state.problem);
  }, []);
  /** A new recording: nothing of an earlier one (or of a start that failed) is carried over. */
  const beginRecording = useCallback(() => {
    archiveActiveRef.current = false;
    savedDirRef.current = null;
    setProblem(null);
  }, []);
  const [editLog] = useState(() => createEditLog((body) => {
    fetch('/api/asr-debug/edit-log', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body, keepalive: body.length < 60_000 }).catch(() => {});
  }));

  // Edits are flushed every few seconds (also while stopped — corrections typed after Stop count),
  // and when the page is closed. Browser errors/warnings go to the archive the same way.
  useEffect(() => {
    const timer = setInterval(() => editLog.flush(), 5000);
    const onHide = () => {
      if (!archiveActiveRef.current) return;
      editLog.flush();
    };
    window.addEventListener('pagehide', onHide);
    const uninstall = installClientLog(
      () => archiveActiveRef.current,
      (body) => { fetch('/api/asr-debug/client-log', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body, keepalive: body.length < 60_000 }).catch(() => {}); },
    );
    return () => { clearInterval(timer); window.removeEventListener('pagehide', onHide); uninstall(); editLog.flush(); };
  }, [editLog]);

  return { archiveActiveRef, editLog, forced, problem, clearProblem, savedDirRef, onArchiveState, beginRecording };
}

export type EditArchive = ReturnType<typeof useEditArchive>;

/**
 * While recording, snapshots what is on screen every minute and once more after
 * stop, so a gap in the transcript can be traced to the stage that lost it.
 */
export function useTranscriptSnapshots(
  stateRef: React.MutableRefObject<SegmentStoreState>,
  isRecording: boolean,
  { archiveActiveRef, editLog }: EditArchive,
) {
  const postTranscriptSnapshot = useCallback(() => {
    if (!archiveActiveRef.current) return;
    const s = stateRef.current;
    // An empty page (e.g. just reloaded) must not overwrite the previous session's snapshot.
    if (!s.ids.length) return;
    const segments = s.ids.map(id => {
      const g = s.byId[id];
      return {
        id, index: g.index, startTime: g.startTime, endTime: g.endTime, status: g.status,
        sourceText: g.sourceText, translatedText: g.translatedText,
        asrText: g.asrText, machineText: g.machineText,
        manualOverride: g.manualOverride, lastSourceChangeAt: g.lastSourceChangeAt, error: g.error,
        ...(g.lyrics ? { lyrics: g.lyrics } : {}),
      };
    });
    return fetch('/api/asr-debug/transcript', {
      method: 'POST', headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ savedAt: Date.now(), sessionId: s.sessionId, segments }),
    }).catch(() => {});
  }, [archiveActiveRef, stateRef]);

  useEffect(() => {
    if (!isRecording) {
      // After stop the last ingest flush / translations may still land a moment later.
      postTranscriptSnapshot();
      editLog.flush();
      const late = setTimeout(() => { postTranscriptSnapshot(); editLog.flush(); }, 4000);
      return () => clearTimeout(late);
    }
    const timer = setInterval(postTranscriptSnapshot, 60_000);
    return () => clearInterval(timer);
  }, [isRecording, postTranscriptSnapshot, editLog]);

  return postTranscriptSnapshot;
}

/**
 * Applies a change of the "Save recording" switch (toolbar or Settings). Switching off first sends
 * what is on screen and the pending edits, because the server stops taking them afterwards.
 */
export function useSaveRecordingSwitch(
  saveRecording: boolean,
  setArchive: (on: boolean) => void,
  postTranscriptSnapshot: () => Promise<unknown> | undefined,
  { archiveActiveRef, editLog, forced, clearProblem }: EditArchive,
) {
  const wantedRef = useLatest(saveRecording);
  const appliedRef = useRef(saveRecording);
  useEffect(() => {
    if (appliedRef.current === saveRecording) return;
    appliedRef.current = saveRecording;
    clearProblem();
    if (saveRecording) { setArchive(true); return; }
    if (forced) return;
    editLog.flush();
    void Promise.resolve(postTranscriptSnapshot()).then(() => {
      if (wantedRef.current) return; // switched on again meanwhile
      setArchive(false);
      archiveActiveRef.current = false;
      // Also needed while recording: during a reconnect the message above reaches nobody. The server
      // keeps the folder of a recording that is still being saved.
      fetch('/api/asr-debug/close', { method: 'POST' }).catch(() => {});
    });
  }, [saveRecording, forced, setArchive, postTranscriptSnapshot, archiveActiveRef, editLog, wantedRef, clearProblem]);
}
