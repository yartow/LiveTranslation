// A continuous log of what the operator changes, for a `dev:record` session (server writes it to
// <session>/edits.jsonl). The 60 s transcript snapshot only shows the final text; this keeps every
// change, including edits that were later reverted and the last minute before the page closed.
// Pure and DOM-free so the entry building is unit-testable; SermonMode wires it to fetch/sendBeacon.

import type { SegmentAction, SegmentStoreState } from './segment-store';

export interface EditLogEntry {
  t: number;
  id: string;
  /** Which action: 'EDIT_SOURCE' | 'REPLACE_SOURCE' | 'SET_TARGET_MANUAL' | 'CLEAR_TARGET_MANUAL' | 'DELETE_SEGMENTS' | 'UNDO_DELETE'. */
  type: string;
  field: 'source' | 'target';
  prev: string;
  next: string;
}

/** The log entry for `action` applied on top of `before`, or null when it is not a human edit or changed nothing. */
export function editLogEntry(action: SegmentAction, before: SegmentStoreState, now: number): EditLogEntry | null {
  switch (action.type) {
    case 'EDIT_SOURCE':
    case 'REPLACE_SOURCE': {
      const seg = before.byId[action.id];
      if (!seg || seg.sourceText === action.sourceText) return null;
      return { t: now, id: action.id, type: action.type, field: 'source', prev: seg.sourceText, next: action.sourceText };
    }
    case 'SET_TARGET_MANUAL': {
      const seg = before.byId[action.id];
      if (!seg || seg.translatedText === action.translatedText) return null;
      return { t: now, id: action.id, type: action.type, field: 'target', prev: seg.translatedText, next: action.translatedText };
    }
    case 'CLEAR_TARGET_MANUAL': {
      const seg = before.byId[action.id];
      if (!seg || !seg.manualOverride) return null;
      return { t: now, id: action.id, type: action.type, field: 'target', prev: seg.translatedText, next: '' };
    }
    default:
      return null;
  }
}

/**
 * Every log entry for `action`: deleting rows (and undoing that) touches several rows at once, each logged
 * as its Dutch and English going away (or coming back); every other action is at most editLogEntry's one.
 */
export function editLogEntries(action: SegmentAction, before: SegmentStoreState, now: number): EditLogEntry[] {
  if (action.type !== 'DELETE_SEGMENTS' && action.type !== 'UNDO_DELETE') {
    const entry = editLogEntry(action, before, now);
    return entry ? [entry] : [];
  }
  const deleting = action.type === 'DELETE_SEGMENTS';
  const segments = action.type === 'DELETE_SEGMENTS'
    ? before.ids.filter(id => action.ids.includes(id)).map(id => before.byId[id])
    : (before.lastDeleted ?? []).map(row => row.segment);
  return segments.flatMap(seg => ([['source', seg.sourceText], ['target', seg.translatedText]] as const)
    .filter(([, text]) => text !== '')
    .map(([field, text]) => ({ t: now, id: seg.id, type: action.type, field, prev: deleting ? text : '', next: deleting ? '' : text })));
}

/** Buffers entries and hands them to `send` as one JSON-lines body per flush. */
export function createEditLog(send: (body: string) => void) {
  let queue: EditLogEntry[] = [];
  return {
    record(entry: EditLogEntry) { queue.push(entry); },
    /** Sends everything buffered; a failing `send` must never break the page. */
    flush() {
      if (!queue.length) return;
      const body = queue.map(e => JSON.stringify(e)).join('\n');
      queue = [];
      try { send(body); } catch { /* a debugging aid */ }
    },
    get size() { return queue.length; },
  };
}
