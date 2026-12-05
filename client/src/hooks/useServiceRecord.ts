// Saves the measured part of the service record (POST /api/sermon/service-record) without a model call: every
// minute while recording, on Stop and shortly after (the last words land late), and after later corrections.
// A page that never recorded saves nothing.

import { useCallback, useEffect, useRef } from 'react';
import type { SettingsUsed } from '../../../shared/service-record';
import type { ActiveInterval } from '@/lib/sermon/activity';
import type { PipelineStats } from '@/lib/sermon/pipeline-stats';
import type { SegmentStoreState } from '@/lib/sermon/segment-store';
import type { ServiceContext } from '@/lib/sermon/service-context';
import { correctionEffort, songsSung } from '@/lib/sermon/service-record';
import { useLatest } from './useLatest';

export function useServiceRecord(opts: {
  state: SegmentStoreState;
  stateRef: React.MutableRefObject<SegmentStoreState>;
  isRecording: boolean;
  getActivity: (sessionId: string) => { intervals: ActiveInterval[]; seconds: number };
  pipelineStats: PipelineStats;
  serviceContext: ServiceContext;
  settingsUsed: SettingsUsed;
}): void {
  const { state, isRecording } = opts;
  const latest = useLatest(opts);
  const dateRef = useRef('');

  const save = useCallback(() => {
    const o = latest.current;
    const s = o.stateRef.current;
    if (!dateRef.current) return;
    const activity = o.getActivity(s.sessionId);
    fetch('/api/sermon/service-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: s.sessionId,
        serviceDate: dateRef.current,
        title: o.serviceContext.title,
        preacher: o.serviceContext.preacher,
        passages: o.serviceContext.passages,
        recordingSeconds: activity.intervals.length ? activity.seconds : null,
        rowCount: s.ids.length,
        correction: correctionEffort(s),
        settings: o.settingsUsed,
        reliability: o.pipelineStats.serviceTotals(),
        songs: songsSung(s),
      }),
    }).then(
      res => { if (!res.ok) console.warn('[service-record] not saved: HTTP', res.status); },
      err => console.warn('[service-record] not saved:', err instanceof Error ? err.message : err),
    );
  }, [latest]);

  const wasRecordingRef = useRef(false);
  useEffect(() => {
    if (isRecording) {
      wasRecordingRef.current = true;
      dateRef.current ||= new Date().toLocaleDateString('en-CA');
      const every = setInterval(save, 60_000);
      return () => clearInterval(every);
    }
    if (!wasRecordingRef.current) return;
    wasRecordingRef.current = false;
    save();
    const late = setTimeout(save, 5000);
    return () => clearTimeout(late);
  }, [isRecording, save]);

  // Corrections and songs added after Stop.
  useEffect(() => {
    if (isRecording || !dateRef.current) return;
    const timer = setTimeout(save, 8000);
    return () => clearTimeout(timer);
  }, [state, isRecording, save]);
}
