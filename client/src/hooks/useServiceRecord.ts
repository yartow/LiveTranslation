// Saves the measured part of the service record (POST /api/sermon/service-record) without a model call: every
// minute while recording, on Stop and shortly after (the last words land late), and after later corrections.
// A page that never recorded saves nothing. Settings and "Today's service" are as they were while recording, so
// changing them afterwards cannot rewrite the record. `pageId` lets the server add up a service that continued
// after a reload.

import { useCallback, useEffect, useRef, useState } from 'react';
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
  const [pageId] = useState(() => Math.random().toString(36).slice(2, 10));
  const frozenRef = useRef({ settingsUsed: opts.settingsUsed, serviceContext: opts.serviceContext });
  useEffect(() => {
    if (isRecording) frozenRef.current = { settingsUsed: opts.settingsUsed, serviceContext: opts.serviceContext };
  });

  const save = useCallback(() => {
    const o = latest.current;
    const s = o.stateRef.current;
    if (!dateRef.current) return;
    const activity = o.getActivity(s.sessionId);
    const { settingsUsed, serviceContext } = frozenRef.current;
    fetch('/api/sermon/service-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CTT-Restart': '1' },
      body: JSON.stringify({
        sessionId: s.sessionId,
        pageId,
        serviceDate: dateRef.current,
        title: serviceContext.title,
        preacher: serviceContext.preacher,
        passages: serviceContext.passages,
        recordingSeconds: activity.intervals.length ? activity.seconds : null,
        rowCount: s.ids.length,
        correction: correctionEffort(s),
        settings: settingsUsed,
        reliability: o.pipelineStats.serviceTotals(),
        songs: songsSung(s),
      }),
    }).then(
      res => { if (!res.ok) console.warn('[service-record] not saved: HTTP', res.status); },
      err => console.warn('[service-record] not saved:', err instanceof Error ? err.message : err),
    );
  }, [latest, pageId]);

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
