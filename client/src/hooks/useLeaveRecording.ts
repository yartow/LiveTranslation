import { useCallback, useEffect, useState } from 'react';
import { guardedNavigate, holdLocation } from '@/lib/leave-guard';

/**
 * While a recording runs, or its last words are still coming in, leaving the sermon page asks first:
 * the app's own question for links and Back, the browser's for closing or reloading the tab. On
 * "leave" the recording is stopped and the page waits for its last words before it goes.
 */
export function useLeaveRecording({ isRecording, isProcessing, stop }: {
  isRecording: boolean;
  isProcessing: boolean;
  stop: () => Promise<void>;
}) {
  const busy = isRecording || isProcessing;
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!busy) return;
    const release = holdLocation(setLeaveTo);
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => { release(); window.removeEventListener('beforeunload', warn); };
  }, [busy]);

  // After the effect above: by the time nothing is busy any more, the page has been released.
  useEffect(() => {
    if (!leaving || leaveTo === null) return;
    if (isRecording) {
      // Still starting up: wait for it, then stop.
      if (!isProcessing) stop().catch(() => {});
      return;
    }
    if (!isProcessing) guardedNavigate(leaveTo);
  }, [leaving, leaveTo, isRecording, isProcessing, stop]);

  const stay = useCallback(() => { setLeaving(false); setLeaveTo(null); }, []);
  const leave = useCallback(() => setLeaving(true), []);

  return { leaveAsked: leaveTo !== null, leaving, stay, leave };
}
