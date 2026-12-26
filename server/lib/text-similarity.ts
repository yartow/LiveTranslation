// Normalized word-bigram Dice coefficient — used by scripture.ts to decide
// whether spoken text matches a Bible verse closely enough to be treated as
// a verbatim reading (spec "Bijbelcitaten" section "Waar eindigt het
// citaat?"). Deliberately simple: this is a coarse verbatim-vs-paraphrase
// signal, not a diff tool. tests/lib/wer.ts has a separate Levenshtein-based
// word-error-rate helper for benchmarking ASR accuracy in tests — different
// purpose (offline test scoring vs. an online per-segment decision) and a
// different cost profile, so it isn't reused here.

const COMBINING_DIACRITICS_RE = /[\u0300-\u036f]/g;

function normalize(text: string): string {
  return text
    .normalize('NFD').replace(COMBINING_DIACRITICS_RE, '') // strip diacritics
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ') // strip punctuation
    .replace(/\s+/g, ' ')
    .trim();
}

function bigrams(text: string): Set<string> {
  const words = normalize(text).split(' ').filter(Boolean);
  if (words.length === 0) return new Set();
  if (words.length === 1) return new Set(words); // unigram fallback so a one-word text isn't unconditionally 0-similarity
  const grams = new Set<string>();
  for (let i = 0; i < words.length - 1; i++) grams.add(`${words[i]} ${words[i + 1]}`);
  return grams;
}

/** Dice coefficient (2 * |A intersect B| / (|A|+|B|)) over word-bigrams, 0-1. Symmetric, cheap, and tolerant of minor ASR/correction noise (dropped articles, punctuation differences). */
export function similarity(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let intersection = 0;
  for (const g of Array.from(A)) if (B.has(g)) intersection++;
  return (2 * intersection) / (A.size + B.size);
}

const wordsOf = (text: string): string[] => normalize(text).split(' ').filter(Boolean);

/** How far into `b` one must read to get the longest possible in-order word match with `a`. */
function reachOfMatch(a: string[], b: string[]): number {
  // row[j] = length of the longest common subsequence of `a` and the first j words of `b`
  const row = new Array<number>(b.length + 1).fill(0);
  for (const word of a) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = word === b[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1]);
      diagonal = above;
    }
  }
  return row.indexOf(row[b.length]);
}

/**
 * True when the start or the end of `passage` was not spoken, i.e. only part of it was read. A few
 * words may be missing or misheard at either edge: at most 3, and fewer for a short verse.
 */
export function isPartialReading(spoken: string, passage: string): boolean {
  const said = wordsOf(spoken);
  const text = wordsOf(passage);
  const allowed = Math.max(1, Math.min(3, Math.floor(text.length * 0.2)));
  const unreadAtEnd = text.length - reachOfMatch(said, text);
  const unreadAtStart = text.length - reachOfMatch(said.slice().reverse(), text.slice().reverse());
  return unreadAtStart > allowed || unreadAtEnd > allowed;
}

/**
 * True when most of what was said is found in `passage`: a short piece of a long verse ("die naar Zijn
 * voornemen geroepen zijn"), which scores too low on similarity() to count as that verse.
 */
export function isPieceOf(spoken: string, passage: string): boolean {
  const said = bigrams(spoken);
  const text = bigrams(passage);
  let shared = 0;
  for (const g of Array.from(said)) if (text.has(g)) shared++;
  return shared >= 3 && shared / said.size >= 0.6;
}
