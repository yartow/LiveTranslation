// What the page measures about a service from its own rows: how much you corrected, and which songs were sung.

import type { CorrectionEffort, SongSung } from '../../../../shared/service-record';
import type { SegmentStoreState } from './segment-store';
import { sameWords } from './markdown';

export function correctionEffort(state: SegmentStoreState): CorrectionEffort {
  const out = { nlRows: 0, nlEdited: 0, enRows: 0, enEdited: 0 };
  for (const id of state.ids) {
    const s = state.byId[id];
    if (s.lyrics) continue;
    if (s.asrText.trim()) {
      out.nlRows++;
      if (!sameWords(s.asrText, s.sourceText)) out.nlEdited++;
    }
    if (s.machineText !== undefined) {
      out.enRows++;
      if (s.manualOverride && !sameWords(s.machineText, s.translatedText)) out.enEdited++;
    }
  }
  return out;
}

export function songsSung(state: SegmentStoreState): SongSung[] {
  const songs = new Map<string, string>();
  for (const id of state.ids) {
    const l = state.byId[id].lyrics;
    if (l?.songId && !songs.has(l.songId)) songs.set(l.songId, l.title ?? '');
  }
  return Array.from(songs, ([songId, title]) => ({ songId, title }));
}
