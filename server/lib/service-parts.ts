// A service that continued after a reload is measured by two pages. Each page's recording time and reliability
// are kept apart (services.parts_json) and added up here.

import type { Reliability } from '../../shared/service-record';

export interface ServicePart {
  recordingSeconds: number | null;
  reliability: Reliability;
}

export function combineParts(parts: ServicePart[]): { recordingSeconds: number | null; reliability: Reliability } {
  const all = parts.map(p => p.reliability);
  const sum = (key: 'chunks' | 'translations' | 'translationFailures' | 'failedRows' | 'rateLimited' | 'reconnects' | 'micFailovers') =>
    all.reduce((n, r) => n + r[key], 0);
  // The typical delay of the whole is approximated by each page's median, weighted by its chunks.
  const timed = all.filter(r => r.typicalDelayMs !== null && r.chunks > 0);
  const weight = timed.reduce((n, r) => n + r.chunks, 0);
  const worst = all.flatMap(r => (r.worstDelayMs === null ? [] : [r.worstDelayMs]));
  const seconds = parts.flatMap(p => (p.recordingSeconds === null ? [] : [p.recordingSeconds]));
  return {
    recordingSeconds: seconds.length ? seconds.reduce((a, b) => a + b, 0) : null,
    reliability: {
      chunks: sum('chunks'),
      typicalDelayMs: weight ? Math.round(timed.reduce((n, r) => n + r.typicalDelayMs! * r.chunks, 0) / weight) : null,
      worstDelayMs: worst.length ? Math.max(...worst) : null,
      translations: sum('translations'), translationFailures: sum('translationFailures'), failedRows: sum('failedRows'),
      rateLimited: sum('rateLimited'), reconnects: sum('reconnects'), micFailovers: sum('micFailovers'),
    },
  };
}
