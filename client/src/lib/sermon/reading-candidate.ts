// Which Bible passage (if any) a segment should be checked against — the client half of the scripture
// pipeline (CLAUDE.md "Scripture pipeline"). Pure so the order of the rules is unit-testable:
//   1. the segment names a reference itself ("Hebreeën 12:1-3, laten we lezen") -> that starts a reading;
//      a chapter alone ("Jesaja 7") starts one that may begin at any verse of that chapter. While a reading
//      is under way, a chapter alone never replaces it on the spot (it may be a remark in passing): the
//      reading goes on, and the named chapter takes over only on a word-for-word verse or when the reading ends,
//   2. else a reading is under way -> the next verse of it,
//   3. else a passage planned for today (service-context.ts) that has not been seen yet -> its first verse,
//      so a reading nobody announced is still caught on its first verbatim verse.

import { findBibleRef } from './bible-ref';
import { passageKey } from './service-context';
import type { ActiveReading } from './segment-store';
import type { ReadingCandidate } from './translate-client';

export interface PickedCandidate {
  readingCandidate?: ReadingCandidate;
  /** How to render the spoken reference in English ("John 3:16") — a hint for the announcement sentence. */
  referenceHint?: string;
  /** The segment's own reference started this candidate (the reading is started at once, before the verdict). */
  ownRef: boolean;
  /** The candidate is a planned passage: it only becomes a reading if the verdict is a verbatim hit. */
  planned: boolean;
  /** The segment names a chapter during a reading: not matching it says nothing about the reading. */
  aside?: boolean;
  /** ...and it is another chapter than the one being read, to be remembered on the reading. */
  named?: { bookNumber: number; chapter: number };
}

export interface PickInput {
  text: string;
  /** The operator said "not scripture" for this row — no detection at all. */
  scriptureOverride?: boolean;
  activeReading: ActiveReading | null;
  plannedPassages?: ReadingCandidate[];
  /** passageKey()s of planned passages already caught or announced. */
  usedPlanned: ReadonlySet<string>;
}

export function pickReadingCandidate(input: PickInput): PickedCandidate {
  const out: PickedCandidate = { ownRef: false, planned: false };
  if (input.scriptureOverride) return out;

  const ref = findBibleRef(input.text);
  const reading = input.activeReading;
  if (ref) {
    out.referenceHint = ref.canonicalEn;
    if (ref.verseStart !== null) {
      out.readingCandidate = { bookNumber: ref.bookNumber, chapter: ref.chapter, verse: ref.verseStart };
      out.ownRef = true;
      return out;
    }
    if (!reading) {
      out.readingCandidate = { bookNumber: ref.bookNumber, chapter: ref.chapter, verse: 1, wholeChapter: true };
      out.ownRef = true;
      return out;
    }
    out.aside = true;
    if (reading.bookNumber !== ref.bookNumber || reading.chapter !== ref.chapter) {
      out.named = { bookNumber: ref.bookNumber, chapter: ref.chapter };
    }
  }
  if (reading) {
    // The sentence that names the other chapter may already quote it, so it is checked too.
    const orChapter = out.named ?? reading.alsoNamed;
    out.readingCandidate = {
      bookNumber: reading.bookNumber,
      chapter: reading.chapter,
      verse: reading.nextVerse,
      ...(reading.wholeChapter ? { wholeChapter: true } : {}),
      ...(orChapter ? { orChapter } : {}),
    };
    return out;
  }
  const next = (input.plannedPassages ?? []).find(p => !input.usedPlanned.has(passageKey(p)));
  if (next) { out.readingCandidate = next; out.planned = true; }
  return out;
}
