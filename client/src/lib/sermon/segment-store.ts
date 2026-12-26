// Pure reducer + selectors for the sermon-mode segment store. Deliberately
// framework-free (no React import) so it can be exercised directly from
// Vitest under environment:'node' — see tests/unit/sermon-segment-store.test.ts.
//
// The state shape is normalized ({ids, byId}), not an array, and every
// action shallow-copies byId and replaces only the touched id(s). That is
// what makes "editing segment 12 leaves every other segment's object
// reference untouched" a property of the reducer itself, not something the
// UI has to be careful about. See segment-model.ts for hashText/isDirty and
// the plan doc for the full rationale.

import { type Segment, type SegmentStatus, type GlossaryWarning, type ScriptureInfo, type LyricsInfo, hashText, isDirty, createSegment } from './segment-model';
import { ensureHeading, stripMarkdown, sameWords } from './markdown';
import { mightBeSongLink } from './lyrics';

/**
 * Tracks an in-progress Bible reading across segments (spec "Bijbelcitaten"
 * §"Waar eindigt het citaat?") — set when a segment's own text resolves a
 * reference (client/src/lib/sermon/bible-ref.ts), consulted for any
 * following segment that doesn't carry its own reference, and advanced
 * (nextVerse) or cleared as translate results come back. Owned by the store
 * so every runBatch (manual refresh, auto-translate) sees the same view —
 * see useTranslationQueue.ts.
 */
export interface ActiveReading {
  bookNumber: number;
  chapter: number;
  /** The verse the NEXT segment without its own reference will be checked against. */
  nextVerse: number;
  /** A segment has matched the passage (verbatim or paraphrase). Until then the reading is only announced ("Hebreeën 12:1-3, laten we lezen") and survives READING_GRACE_SEGMENTS non-matching segments; once matched, the first non-matching segment ends it. */
  matched: boolean;
  /** Non-matching segments seen since the announcement (only counted while !matched). */
  misses: number;
  /** Started by a chapter alone ("Jesaja 7"): verses may be skipped, so it survives CHAPTER_GRACE_SEGMENTS non-matching segments, also after a match. */
  wholeChapter?: boolean;
  /** Another chapter named while this reading runs; it takes over when this one ends (or on a verbatim verse of it). */
  alsoNamed?: { bookNumber: number; chapter: number };
}

/** How many segments after an announcement may fail to match before the reading is dropped — the announcement itself plus a little commentary ("laten we dat nog gaan lezen") before the text. */
export const READING_GRACE_SEGMENTS = 3;
/** Longer, for a reading known only by its chapter: there is often some explanation before and between the verses. */
export const CHAPTER_GRACE_SEGMENTS = 6;

export interface SegmentStoreState {
  ids: string[];
  byId: Record<string, Segment>;
  nextSeq: number;
  sessionId: string;
  activeReading: ActiveReading | null;
  /** The rows removed by the latest DELETE_SEGMENTS, with the position each had: what UNDO_DELETE puts back. Not restored after a reload. */
  lastDeleted?: DeletedRow[];
}

export interface DeletedRow {
  segment: Segment;
  index: number;
}

export function initState(sessionId: string): SegmentStoreState {
  return { ids: [], byId: {}, nextSeq: 0, sessionId, activeReading: null };
}

/** Deterministic, human-readable ids (seg_<sessionId>_<n>) rather than crypto.randomUUID() — see plan §2. */
export function nextSegmentId(state: SegmentStoreState): string {
  return `seg_${state.sessionId}_${state.nextSeq}`;
}

/**
 * True when a segment is safe for a live/automatic write (UPDATE_PROVISIONAL,
 * COMPLETE_PROVISIONAL) — it exists, is still a live PROVISIONAL row, and the
 * human hasn't taken it over via a manual override or a source edit ("nooit over
 * een mens heen" — plan §2/§3). A row that has moved on (finalized, translating,
 * translated — e.g. auto-translated after a long pause) is no longer live: the
 * ingest buffer releases it and the speaker's next words open a new row, instead
 * of growing a row that already carries a translation.
 * Exported so useSermonIngest.ts can make the identical decision *before*
 * dispatching, and fall back to opening a new segment instead of silently
 * losing live text to what would otherwise be a no-op write inside the
 * reducer — see its applyEffects for the fallback.
 */
export function canWriteLive(seg: Segment | undefined): seg is Segment {
  return !!seg && !seg.manualOverride && seg.status === 'PROVISIONAL';
}

export type SegmentAction =
  // `id` is optional: tests and static seeding let the reducer assign one via
  // nextSegmentId(). useSermonIngest.ts always supplies its own explicit id
  // instead, because it must know a PROVISIONAL segment's real id
  // synchronously (to later target it with UPDATE_PROVISIONAL/
  // COMPLETE_PROVISIONAL) without racing React's batched state updates —
  // peeking nextSegmentId(state) from a ref between two dispatches in the
  // same tick is not safe, since the ref may not have caught up yet.
  | { type: 'APPEND_SEGMENT'; id?: string; sourceText: string; startTime: number; endTime: number; approximateTiming?: boolean; status?: SegmentStatus; lyrics?: LyricsInfo; now: number }
  // "Add lyrics": the pending row `id` is replaced, in place, by the song's rows (lib/sermon/lyrics.ts).
  | { type: 'REPLACE_WITH_LYRICS'; id: string; rows: LyricsRow[]; now: number }
  | { type: 'UPDATE_PROVISIONAL'; id: string; sourceText: string; endTime: number; now: number }
  | { type: 'COMPLETE_PROVISIONAL'; id: string; sourceText: string; endTime: number; now: number }
  | { type: 'EDIT_SOURCE'; id: string; sourceText: string; now: number }
  // A programmatic source edit (e.g. "Add to glossary" fixing the misheard words in the row):
  // like EDIT_SOURCE, but the textarea does not hold this text yet, so sourceRevision is bumped
  // and SourceCell writes it into the DOM.
  | { type: 'REPLACE_SOURCE'; id: string; sourceText: string; now: number }
  | { type: 'SET_TARGET_MANUAL'; id: string; translatedText: string; now: number }
  // The human emptied a hand-typed translation: give the row back to the translator.
  | { type: 'CLEAR_TARGET_MANUAL'; id: string }
  | { type: 'MARK_TRANSLATING'; ids: string[] }
  | { type: 'APPLY_TRANSLATION'; id: string; translation: string; requestHash: string; warnings?: GlossaryWarning[]; fidelity?: number; lowFidelity?: boolean }
  | { type: 'SET_ERROR'; id: string; error: string; requestHash: string }
  // Scripture pipeline (see ActiveReading above and CLAUDE.md "Scripture pipeline").
  | { type: 'APPLY_SCRIPTURE'; id: string; text: string; reference: string; version: ScriptureInfo['version']; requestHash: string }
  | { type: 'CLEAR_SCRIPTURE'; id: string; now: number }
  | { type: 'SET_ACTIVE_READING'; bookNumber: number; chapter: number; verse: number; matched?: boolean; wholeChapter?: boolean }
  | { type: 'NOTE_READING_MISS' }
  | { type: 'NOTE_CHAPTER_NAMED'; bookNumber: number; chapter: number }
  | { type: 'CLEAR_ACTIVE_READING' }
  // The operator asks for a new machine translation of a row they had written themselves: their text stays on
  // screen until the new one arrives, so a failed call loses nothing.
  | { type: 'RELEASE_TARGET'; id: string }
  | { type: 'CLEAR_ALL'; sessionId: string }
  // The operator removes rows (Dutch and English together); one level of undo.
  | { type: 'DELETE_SEGMENTS'; ids: string[] }
  | { type: 'UNDO_DELETE' }
  | { type: 'FORGET_DELETED' }
  // Autosave restore (see restoredState): replaces the whole store.
  | { type: 'RESTORE_STATE'; state: SegmentStoreState };

/**
 * Turns a saved store (IndexedDB autosave, see session-db.ts) back into a usable one for a new page
 * load, or null if it isn't a store at all. In-flight work does not survive a reload: TRANSLATING and
 * PROVISIONAL rows become PENDING (they get translated again), the active Bible reading is dropped,
 * and the given `sessionId` is used (see restoreSessionId).
 */
/**
 * Which session a restore continues. A recent autosave restored onto an empty grid is the same service, so it keeps
 * its id: one service record and one transcript file. Row ids stay unique because `nextSeq` is restored too. An
 * older one, or one restored under new rows (possibly recording already), stays under the new page's id.
 */
export function restoreSessionId(saved: unknown, savedAt: number, current: SegmentStoreState, now: number): string {
  const old = (saved as Partial<SegmentStoreState> | null)?.sessionId;
  const recent = now - savedAt < 6 * 60 * 60_000;
  return typeof old === 'string' && old && recent && current.ids.length === 0 ? old : current.sessionId;
}

export function restoredState(saved: unknown, sessionId: string): SegmentStoreState | null {
  const s = saved as Partial<SegmentStoreState> | null;
  if (!s || !Array.isArray(s.ids) || !s.byId || typeof s.byId !== 'object') return null;
  const ids: string[] = [];
  const byId: Record<string, Segment> = {};
  for (const id of s.ids) {
    const seg = s.byId[id];
    if (!seg || typeof seg.sourceText !== 'string' || typeof seg.translatedText !== 'string') continue;
    const inFlight = seg.status === 'TRANSLATING' || seg.status === 'PROVISIONAL';
    byId[id] = {
      ...seg,
      asrText: typeof seg.asrText === 'string' ? seg.asrText : seg.sourceText,
      status: inFlight ? 'PENDING' : seg.status,
      index: ids.length,
    };
    ids.push(id);
  }
  return { ids, byId, nextSeq: Math.max(typeof s.nextSeq === 'number' ? s.nextSeq : 0, ids.length), sessionId, activeReading: null };
}

/**
 * Restore on top of a grid that already has rows (recording started before the offer was answered): the
 * restored rows go first, the page's own rows after them, so neither session is lost. The current page's
 * session id, open reading and row ids are kept (live rows may still be bound to them).
 */
export function mergeRestored(restored: SegmentStoreState, current: SegmentStoreState): SegmentStoreState {
  const ids: string[] = [];
  const byId: Record<string, Segment> = {};
  for (const id of [...restored.ids, ...current.ids]) {
    if (byId[id]) continue; // an id present in both: the current row wins below
    ids.push(id);
    byId[id] = restored.byId[id] ?? current.byId[id];
  }
  for (const id of current.ids) byId[id] = current.byId[id];
  ids.forEach((id, i) => { byId[id] = { ...byId[id], index: i }; });
  return { ...current, ids, byId, nextSeq: Math.max(restored.nextSeq, current.nextSeq, ids.length) };
}

function replace(state: SegmentStoreState, id: string, segment: Segment): SegmentStoreState {
  return { ...state, byId: { ...state.byId, [id]: segment } };
}

/** Makes every row's `index` match its position, replacing only the rows that moved (mutates `byId`, a fresh copy). */
function renumber(ids: string[], byId: Record<string, Segment>): void {
  ids.forEach((id, i) => { if (byId[id].index !== i) byId[id] = { ...byId[id], index: i }; });
}

// A stale APPLY_TRANSLATION/SET_ERROR reply is normally harmless to just drop
// — whatever changed sourceText in the meantime (EDIT_SOURCE, UPDATE_
// PROVISIONAL, COMPLETE_PROVISIONAL) already moved the row's status off
// TRANSLATING. But if none of those happened to run first, dropping the
// reply would leave the row stuck at TRANSLATING forever — selectTranslatable
// excludes it and no per-row button is shown for that status. Force it back
// to EDITED (dirty, translatable) as a last-resort recovery so a rejected
// reply can never permanently strand a row.
function recoverFromStaleReply(state: SegmentStoreState, id: string, seg: Segment): SegmentStoreState {
  if (seg.status !== 'TRANSLATING') return state;
  return replace(state, id, { ...seg, status: 'EDITED' });
}

export function segmentReducer(state: SegmentStoreState, action: SegmentAction): SegmentStoreState {
  switch (action.type) {
    case 'APPEND_SEGMENT': {
      const id = action.id ?? nextSegmentId(state);
      // An id collision should never happen — ids are meant to be unique for
      // the store's lifetime. Refusing to overwrite turns what used to be a
      // silent data-loss bug (a caller-supplied id from a previous session
      // clobbering an existing, possibly already-translated row) into a loud,
      // debuggable no-op instead. See useSermonIngest.ts's session-scoped
      // live ids, which is what stops this from firing in the first place.
      if (state.byId[id]) {
        if (typeof console !== 'undefined') {
          console.warn(`[segment-store] APPEND_SEGMENT ignored: id "${id}" already exists`);
        }
        return state;
      }
      const segment = createSegment({
        id,
        index: state.ids.length,
        sourceText: action.sourceText,
        startTime: action.startTime,
        endTime: action.endTime,
        approximateTiming: action.approximateTiming,
        status: action.status,
        now: action.now,
      });
      if (action.lyrics) segment.lyrics = action.lyrics;
      return {
        ...state,
        ids: [...state.ids, id],
        byId: { ...state.byId, [id]: segment },
        nextSeq: state.nextSeq + 1,
      };
    }

    // The song goes exactly where its pending row is, even when live rows were added after it meanwhile;
    // every row from there on is renumbered (useListenerBroadcast resends lines whose index changed).
    // A row that comes with English is the operator's text, like a hand-typed one: manualOverride, never
    // re-translated. asrText = sourceText, so the Dutch counts as "nothing corrected" (edit suggestions).
    case 'REPLACE_WITH_LYRICS': {
      const at = state.ids.indexOf(action.id);
      const pending = state.byId[action.id];
      if (at === -1 || pending?.lyrics?.part !== 'pending' || !action.rows.length) return state;
      const byId = { ...state.byId };
      delete byId[action.id];
      const newIds: string[] = [];
      let seq = state.nextSeq;
      for (const row of action.rows) {
        const id = `seg_${state.sessionId}_${seq++}`;
        const seg = createSegment({
          id, index: 0, sourceText: row.sourceText, startTime: pending.startTime, endTime: pending.endTime,
          approximateTiming: pending.approximateTiming, now: action.now,
        });
        seg.lyrics = row.lyrics;
        if (row.translatedText) {
          seg.translatedText = row.translatedText;
          seg.manualOverride = true;
          seg.status = 'TRANSLATED';
        }
        byId[id] = seg;
        newIds.push(id);
      }
      const ids = [...state.ids.slice(0, at), ...newIds, ...state.ids.slice(at + 1)];
      for (let i = at; i < ids.length; i++) {
        if (byId[ids[i]].index !== i) byId[ids[i]] = { ...byId[ids[i]], index: i };
      }
      return { ...state, ids, byId, nextSeq: seq };
    }

    // A live-arriving update to a PROVISIONAL segment's text, or a boundary
    // arriving and finalizing it. Both must never clobber a row the human
    // has started editing — see plan §2/§3, "nooit over een mens heen".
    case 'UPDATE_PROVISIONAL': {
      const seg = state.byId[action.id];
      if (!canWriteLive(seg)) return state;
      return replace(state, action.id, {
        ...seg,
        sourceText: action.sourceText,
        asrText: action.sourceText,
        endTime: action.endTime,
        status: 'PROVISIONAL',
        asrAt: action.now,
        lastSourceChangeAt: action.now,
        sourceRevision: seg.sourceRevision + 1,
      });
    }

    case 'COMPLETE_PROVISIONAL': {
      const seg = state.byId[action.id];
      if (!canWriteLive(seg)) return state;
      return replace(state, action.id, {
        ...seg,
        sourceText: action.sourceText,
        asrText: action.sourceText,
        endTime: action.endTime,
        status: 'PENDING',
        approximateTiming: seg.approximateTiming,
        asrAt: action.now,
        lastSourceChangeAt: action.now,
        sourceRevision: seg.sourceRevision + 1,
      });
    }

    // Human edit. This is the only action that sets status EDITED, and it is
    // the only writer of sourceText that must NOT bump sourceRevision — the
    // textarea already holds this exact text (it's an uncontrolled input),
    // so there is nothing for the UI layer to imperatively re-sync.
    case 'EDIT_SOURCE': {
      const seg = state.byId[action.id];
      if (!seg) return state;
      return replace(state, action.id, {
        ...seg,
        sourceText: action.sourceText,
        status: 'EDITED',
        lastSourceChangeAt: action.now,
        glossaryWarnings: undefined,
        fidelity: undefined,
        lowFidelity: undefined, // stale against the edited source — a fresh translation will re-check
        scripture: undefined, // stale — a corrected/edited reference gets a fresh lookup on the next translate
        scriptureOverride: false, // an edit is a fresh start — re-enable scripture detection even if the human previously dismissed it
      });
    }

    case 'REPLACE_SOURCE': {
      const seg = state.byId[action.id];
      if (!seg) return state;
      return replace(state, action.id, {
        ...seg,
        sourceText: action.sourceText,
        status: 'EDITED',
        lastSourceChangeAt: action.now,
        sourceRevision: seg.sourceRevision + 1,
        glossaryWarnings: undefined,
        fidelity: undefined,
        lowFidelity: undefined,
        scripture: undefined,
        scriptureOverride: false,
      });
    }

    case 'SET_TARGET_MANUAL': {
      const seg = state.byId[action.id];
      if (!seg) return state;
      return replace(state, action.id, {
        ...seg,
        translatedText: action.translatedText,
        manualOverride: true,
        status: 'TRANSLATED',
        error: undefined,
        glossaryWarnings: undefined,
        fidelity: undefined,
        lowFidelity: undefined, // the human's hand-written translation is authoritative
        // A verse that is only re-formatted (a "> " quote, **bold**) is still that verse: its reference stays, which is
        // how the extra-language phones know to show it from their own Bible (selectPublishableLines). Changed words
        // make it the operator's own text, which is translated like any other.
        scripture: seg.scripture && sameWords(action.translatedText, seg.scripture.verses) ? seg.scripture : undefined,
      });
    }

    // Hand the row back to the machine after the human emptied their own
    // translation: translatedHash null makes it dirty again (isDirty), so
    // auto-translate / Refresh fill it. PENDING because there is no translation
    // left; selectPublishableLines skips it (empty text) so phones keep the last
    // line they had until a new one arrives.
    case 'CLEAR_TARGET_MANUAL': {
      const seg = state.byId[action.id];
      if (!seg || !seg.manualOverride) return state;
      return replace(state, action.id, {
        ...seg,
        translatedText: '',
        machineText: undefined,
        translatedHash: null,
        manualOverride: false,
        status: 'PENDING',
        error: undefined,
      });
    }

    case 'RELEASE_TARGET': {
      const seg = state.byId[action.id];
      if (!seg || !seg.manualOverride) return state;
      return replace(state, action.id, { ...seg, manualOverride: false, translatedHash: null, status: 'EDITED', error: undefined });
    }

    case 'MARK_TRANSLATING': {
      let byId = state.byId;
      let changed = false;
      for (const id of action.ids) {
        const seg = byId[id];
        if (!seg || seg.manualOverride) continue;
        if (!changed) { byId = { ...byId }; changed = true; }
        byId[id] = { ...seg, status: 'TRANSLATING' };
      }
      return changed ? { ...state, byId } : state;
    }

    // Guarded against staleness: if the human kept editing while this
    // translation was in flight, requestHash no longer matches the current
    // sourceText hash and the result is discarded — the row stays dirty and
    // will be picked up by the next refresh. Also discarded if the human
    // applied a manual override in the meantime (AC4).
    case 'APPLY_TRANSLATION': {
      const seg = state.byId[action.id];
      if (!seg) return state;
      if (seg.manualOverride) return state;
      if (hashText(seg.sourceText) !== action.requestHash) return recoverFromStaleReply(state, action.id, seg);
      return replace(state, action.id, {
        ...seg,
        translatedText: action.translation,
        machineText: action.translation,
        translatedHash: action.requestHash,
        status: 'TRANSLATED',
        error: undefined,
        glossaryWarnings: action.warnings,
        fidelity: action.fidelity,
        lowFidelity: action.lowFidelity,
        scripture: undefined, // may have been SCRIPTURE before a corrected source resolved to an ordinary translation
      });
    }

    case 'SET_ERROR': {
      const seg = state.byId[action.id];
      if (!seg) return state;
      if (seg.manualOverride) return state;
      if (hashText(seg.sourceText) !== action.requestHash) return recoverFromStaleReply(state, action.id, seg);
      return replace(state, action.id, { ...seg, status: 'ERROR', error: action.error, glossaryWarnings: undefined, fidelity: undefined, lowFidelity: undefined });
    }

    // A verbatim reading (server/lib/scripture.ts) — the exact quoted verse
    // text, not a model translation. Uses the same requestHash staleness
    // guard and translatedHash bookkeeping as APPLY_TRANSLATION, which is
    // what makes a SCRIPTURE segment behave exactly like the spec requires:
    // not auto-retranslated (isDirty is false once translatedHash matches),
    // but a source edit re-dirties it and the next translate re-adjudicates.
    case 'APPLY_SCRIPTURE': {
      const seg = state.byId[action.id];
      if (!seg) return state;
      if (seg.manualOverride) return state;
      if (hashText(seg.sourceText) !== action.requestHash) return recoverFromStaleReply(state, action.id, seg);
      return replace(state, action.id, {
        ...seg,
        translatedText: action.text,
        machineText: action.text,
        translatedHash: action.requestHash,
        status: 'SCRIPTURE',
        error: undefined,
        glossaryWarnings: undefined,
        fidelity: undefined,
        lowFidelity: undefined,
        scripture: { reference: action.reference, version: action.version, verses: action.text },
      });
    }

    // Human says "this isn't scripture" — re-dirty so the next refresh
    // translates it normally, and remember not to re-detect a reference in
    // this row's current text (scriptureOverride), until the human edits it
    // again (see EDIT_SOURCE, which resets scriptureOverride to false).
    case 'CLEAR_SCRIPTURE': {
      const seg = state.byId[action.id];
      if (!seg) return state;
      return replace(state, action.id, {
        ...seg,
        status: 'EDITED',
        scripture: undefined,
        scriptureOverride: true,
        // sourceText itself didn't change, so translatedHash would still
        // match it and isDirty() would say "not dirty" despite status
        // EDITED — null it out (same as a never-translated segment) so this
        // row is genuinely picked up by the next refresh/auto-translate.
        translatedHash: null,
        lastSourceChangeAt: action.now,
      });
    }

    case 'SET_ACTIVE_READING': {
      // Moving on within the same chapter keeps the other chapter that was named; anything else drops it.
      const prev = state.activeReading;
      const alsoNamed = prev && prev.bookNumber === action.bookNumber && prev.chapter === action.chapter ? prev.alsoNamed : undefined;
      return {
        ...state,
        activeReading: { bookNumber: action.bookNumber, chapter: action.chapter, nextVerse: action.verse, matched: action.matched ?? false, misses: 0, ...(action.wholeChapter ? { wholeChapter: true } : {}), ...(alsoNamed ? { alsoNamed } : {}) },
      };
    }

    case 'NOTE_CHAPTER_NAMED':
      if (!state.activeReading) return state;
      return { ...state, activeReading: { ...state.activeReading, alsoNamed: { bookNumber: action.bookNumber, chapter: action.chapter } } };

    case 'NOTE_READING_MISS': {
      const reading = state.activeReading;
      if (!reading) return state;
      // A matched reading that stops matching has ended; an announced-but-unmatched one gets a grace period.
      const grace = reading.wholeChapter ? CHAPTER_GRACE_SEGMENTS : READING_GRACE_SEGMENTS;
      if ((reading.matched && !reading.wholeChapter) || reading.misses + 1 >= grace) {
        const next: ActiveReading | null = reading.alsoNamed
          ? { ...reading.alsoNamed, nextVerse: 1, matched: false, misses: 0, wholeChapter: true }
          : null;
        return { ...state, activeReading: next };
      }
      return { ...state, activeReading: { ...reading, misses: reading.misses + 1 } };
    }

    case 'CLEAR_ACTIVE_READING':
      return state.activeReading === null ? state : { ...state, activeReading: null };

    case 'CLEAR_ALL':
      return initState(action.sessionId);

    case 'RESTORE_STATE':
      return action.state;

    // nextSeq is left alone, so a deleted row's id is never handed out again. A late translation reply for a
    // deleted row finds no row and is dropped; the ingest buffer releases a deleted live row (canWriteLive).
    case 'DELETE_SEGMENTS': {
      const doomed = new Set(action.ids);
      const deleted: DeletedRow[] = [];
      const ids: string[] = [];
      const byId = { ...state.byId };
      state.ids.forEach((id, index) => {
        if (!doomed.has(id)) { ids.push(id); return; }
        deleted.push({ segment: byId[id], index });
        delete byId[id];
      });
      if (!deleted.length) return state;
      renumber(ids, byId);
      return { ...state, ids, byId, lastDeleted: deleted };
    }

    // Rows go back where they were (ascending, so earlier insertions make room for later ones). A row that was
    // live or mid-translation comes back PENDING: nothing is going to finish it.
    case 'UNDO_DELETE': {
      if (!state.lastDeleted) return state;
      const ids = [...state.ids];
      const byId = { ...state.byId };
      for (const { segment, index } of state.lastDeleted) {
        if (byId[segment.id]) continue;
        const inFlight = segment.status === 'TRANSLATING' || segment.status === 'PROVISIONAL';
        byId[segment.id] = inFlight ? { ...segment, status: 'PENDING' } : segment;
        ids.splice(Math.min(index, ids.length), 0, segment.id);
      }
      renumber(ids, byId);
      return { ...state, ids, byId, lastDeleted: undefined };
    }

    case 'FORGET_DELETED':
      return state.lastDeleted ? { ...state, lastDeleted: undefined } : state;

    default:
      return state;
  }
}

// ── Selectors ────────────────────────────────────────────────────────────

export function selectOrdered(state: SegmentStoreState): Segment[] {
  return state.ids.map(id => state.byId[id]);
}

/**
 * Rows with nothing to translate: one added by hand (SermonMode's "Add row") whose Dutch is
 * still blank. It is "dirty" by hash (no translation yet) but there is no text to send.
 */
/** An "Add lyrics" row that holds no more than the song link it is waiting for. */
const awaitsSongLink = (seg: Segment, text: string): boolean => seg.lyrics?.part === 'pending' && mightBeSongLink(text);

/** Nothing to translate: no Dutch yet, or an "Add lyrics" row still waiting for its song link. */
export const hasNoSource = (seg: Segment): boolean => !seg.sourceText.trim() || awaitsSongLink(seg, seg.sourceText);

export function selectDirtyIds(state: SegmentStoreState): string[] {
  return state.ids.filter(id => !hasNoSource(state.byId[id]) && isDirty(state.byId[id]));
}

/** The ids from `from` to `to` inclusive, in either direction (Shift+click on the row checkboxes). Just `to` when `from` is gone. */
export function selectRange(state: SegmentStoreState, from: string, to: string): string[] {
  const a = state.ids.indexOf(from), b = state.ids.indexOf(to);
  if (b === -1) return [];
  return a === -1 ? [to] : state.ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** The row after `id` (null for the last row or an unknown id) — where Return moves to. */
export function selectNextId(state: SegmentStoreState, id: string): string | null {
  const idx = state.ids.indexOf(id);
  return idx === -1 ? null : state.ids[idx + 1] ?? null;
}

export interface TranslatableConfig {
  stabilityMs: number;
}

/**
 * A live row untouched this long is no longer growing — chunks arrive at least
 * every ~15 s (the sermon max chunk length) plus transcription latency. Only a
 * backstop: the ingest buffer's hard cap and stop() finalize rows explicitly.
 */
const PROVISIONAL_IDLE_MS = 30_000;

/**
 * Segments eligible for *automatic* translation: dirty, not already in
 * flight, not manually overridden, and unchanged for at least stabilityMs —
 * the debounce that keeps us from translating text Whisper is still
 * revising. Manual Refresh bypasses this selector entirely (it calls
 * selectDirtyIds directly) because the human explicitly asked for it.
 */
export function selectTranslatable(state: SegmentStoreState, cfg: TranslatableConfig, now: number): string[] {
  return state.ids.filter(id => {
    const seg = state.byId[id];
    if (hasNoSource(seg)) return false;
    // ERROR is deliberately excluded from the automatic loop: SET_ERROR never
    // touches translatedHash, so an errored segment stays dirty forever — if
    // ERROR were auto-retried, one failed call (e.g. a transient 429) would
    // get re-queued every tick indefinitely, hammering the server rate
    // limiter and starving every other segment's translation too. Retrying
    // an ERROR row is a deliberate human action (the AlertCircle button in
    // SegmentRow.tsx), part of a manual "Refresh all" (selectDirtyIds), or the
    // paced retry in retry-failed.ts.
    if (seg.manualOverride || seg.status === 'TRANSLATING' || seg.status === 'ERROR') return false;
    // A live row is still growing (ingest-buffer's early display keeps one open
    // for the whole block) — translating its half-sentence would be redone, and
    // shown, a few seconds later. It becomes PENDING when the block is finalized.
    // One that hasn't grown for PROVISIONAL_IDLE_MS is abandoned (recording
    // stopped mid-block, a long silence) and is translated as it stands.
    if (seg.status === 'PROVISIONAL' && now - seg.lastSourceChangeAt < PROVISIONAL_IDLE_MS) return false;
    if (!isDirty(seg)) return false;
    return now - seg.lastSourceChangeAt >= cfg.stabilityMs;
  });
}

/**
 * Cheap "could selectTranslatable ever return something?" check, ignoring the time-based rules
 * (stability debounce, provisional idle). The auto-translate tick only needs to run while this is
 * true: an idle page with nothing dirty has nothing to poll for. A row that turns dirty (typing,
 * a new live row) changes the store, which re-evaluates this and re-arms the tick.
 */
export function hasTranslatableWork(state: SegmentStoreState): boolean {
  return state.ids.some(id => {
    const seg = state.byId[id];
    if (hasNoSource(seg)) return false;
    if (seg.manualOverride || seg.status === 'TRANSLATING' || seg.status === 'ERROR') return false;
    return isDirty(seg);
  });
}

export interface SegmentContext {
  before: string[];
  after: string[];
}

/** Read-only neighbour sentences for the <CONTEXT_VOOR>/<CONTEXT_NA> prompt blocks. */
export function selectContext(state: SegmentStoreState, id: string, before: number, after: number): SegmentContext {
  const idx = state.ids.indexOf(id);
  if (idx === -1) return { before: [], after: [] };
  const beforeIds = state.ids.slice(Math.max(0, idx - before), idx);
  const afterIds = state.ids.slice(idx + 1, idx + 1 + after);
  return {
    before: beforeIds.map(i => state.byId[i].sourceText),
    after: afterIds.map(i => state.byId[i].sourceText),
  };
}

/** One row of a song for REPLACE_WITH_LYRICS — built by lib/sermon/lyrics.ts's lyricsRows. */
export interface LyricsRow {
  sourceText: string;
  /** Set when AllSongs has the English: shown as is, never translated. */
  translatedText?: string;
  lyrics: LyricsInfo;
}

/** English-only line handed to useListenerBroadcast.ts — deliberately has no sourceText field, see listener-hub.ts's header comment for why that matters. */
export interface PublishableLine {
  id: string;
  index: number;
  text: string;
  /** The operator typed this line (manualOverride). Client-side only — never sent to the hub; it just decides whether a change reads as a revision. See useListenerBroadcast.ts's computeBatch. */
  manual: boolean;
  /**
   * English reference ("John 3:16-18") when this line is still exactly a verbatim Bible reading — the row was
   * filled from the Bible text and its words have not been changed since (markdown such as a "> " quote does
   * not count as a change). Client-side only; useListenerBroadcast.ts sends it to the hub as a hint, beside the
   * line, so phones in Hindi/Tamil/Chinese get the verse from their own Bible. Never part of the hub's line.
   */
  scripture?: string;
}

/**
 * Segments fit to show a listener: translated (or a verbatim scripture
 * substitution, or a human's hand-written override) with non-empty text.
 * Deliberately excludes PENDING/PROVISIONAL (nothing to show yet), TRANSLATING
 * (mid-flight, could still error), EDITED (dirty — the human is mid-revision
 * and the on-screen translatedText is now stale against sourceText), and
 * ERROR. This is the single source of truth for "finished enough to publish"
 * — see useListenerBroadcast.ts, which diffs this list against what it last
 * sent to detect edits.
 */
export function selectPublishableLines(state: SegmentStoreState): PublishableLine[] {
  const lines: PublishableLine[] = [];
  for (const id of state.ids) {
    const seg = state.byId[id];
    if (!seg.translatedText.trim() || awaitsSongLink(seg, seg.translatedText)) continue;
    if (seg.status !== 'TRANSLATED' && seg.status !== 'SCRIPTURE' && !seg.manualOverride) continue;
    // A song's title row is a heading on the phones and in the saved transcript.
    const text = seg.lyrics?.part === 'title' ? ensureHeading(seg.translatedText) : seg.translatedText;
    const verbatim = !!seg.scripture && !seg.lyrics && sameWords(seg.translatedText, seg.scripture.verses);
    lines.push({ id: seg.id, index: seg.index, text, manual: seg.manualOverride, ...(verbatim ? { scripture: seg.scripture!.reference } : {}) });
  }
  return lines;
}

/** One earlier hand correction, as handed to the translator (see server/lib/sermon-prompt.ts's CorrectionExample). */
export interface CorrectionExample {
  source: string;
  machine?: string;
  human: string;
}

const EXAMPLE_FIELD_MAX = 400;

/**
 * The operator's most recent hand-typed translations, oldest first, for the translator to learn their
 * style and terminology from: a row they wrote or changed (manualOverride) with its Dutch, and the machine
 * version they changed it from when there was one (machineText; absent = typed from scratch). A row whose
 * text equals the machine text taught nothing and is skipped. Markdown the operator typed for the phones
 * (`> quote`, `**bold**` — see markdown.ts) is stripped first: a formatting-only edit is not a correction, and
 * the translator must not learn to emit markdown. Fields are capped to keep the prompt small.
 */
export function selectCorrectionExamples(state: SegmentStoreState, max = 5): CorrectionExample[] {
  const picked: CorrectionExample[] = [];
  for (let i = state.ids.length - 1; i >= 0 && picked.length < max; i--) {
    const seg = state.byId[state.ids[i]];
    if (!seg.manualOverride || seg.lyrics) continue;
    const human = stripMarkdown(seg.translatedText), source = seg.sourceText.trim(), machine = seg.machineText?.trim();
    if (!human || !source || (machine !== undefined && human === stripMarkdown(machine))) continue;
    picked.push({
      source: source.slice(0, EXAMPLE_FIELD_MAX),
      ...(machine ? { machine: machine.slice(0, EXAMPLE_FIELD_MAX) } : {}),
      human: human.slice(0, EXAMPLE_FIELD_MAX),
    });
  }
  return picked.reverse();
}
