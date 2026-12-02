// The 66 books by their English names, in canonical order (position + 1 = book number, the same numbering as
// client/src/lib/sermon/bible-books.generated.ts — tests/unit/sermon-analysis.test.ts checks they agree). The server
// uses this to turn what the model says ("Romans", "psalm") into a book number for the statistics database
// without reading data/bible/*, which is gitignored and not built everywhere.

export const BIBLE_BOOK_NAMES: readonly string[] = [
  'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth', '1 Samuel', '2 Samuel',
  '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra', 'Nehemiah', 'Esther', 'Job', 'Psalms', 'Proverbs',
  'Ecclesiastes', 'Song of Solomon', 'Isaiah', 'Jeremiah', 'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos',
  'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah', 'Malachi', 'Matthew',
  'Mark', 'Luke', 'John', 'Acts', 'Romans', '1 Corinthians', '2 Corinthians', 'Galatians', 'Ephesians', 'Philippians',
  'Colossians', '1 Thessalonians', '2 Thessalonians', '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James', '1 Peter',
  '2 Peter', '1 John', '2 John', '3 John', 'Jude', 'Revelation',
];

const ALIASES: Record<string, string> = {
  psalm: 'psalms', 'song of songs': 'song of solomon', 'songs of solomon': 'song of solomon', canticles: 'song of solomon',
  revelations: 'revelation', 'revelation of john': 'revelation', 'the revelation': 'revelation',
};

const key = (s: string): string => s.toLowerCase().replace(/\./g, '').replace(/^(i{1,3})\s+/, (_m, r: string) => `${r.length} `).replace(/^(\d)(st|nd|rd)\s+/, '$1 ').replace(/\s+/g, ' ').trim();

const BY_KEY = new Map<string, number>(BIBLE_BOOK_NAMES.map((name, i) => [key(name), i + 1]));

/** "romans", "Psalm", "1st John", "II Kings" -> the book number 1..66, or null. */
export function bookNumberFor(raw: string): number | null {
  const k = key(raw);
  return BY_KEY.get(ALIASES[k] ?? k) ?? null;
}

export function bookName(bookNumber: number): string | null {
  return BIBLE_BOOK_NAMES[bookNumber - 1] ?? null;
}

export interface PassageRef {
  bookNumber: number;
  chapter: number;
  /** null = the whole chapter ("Romans 8"). */
  verseStart: number | null;
  verseEnd: number | null;
}

/** "Romans 8", "Romans 8:28", "Romans 8:1-11". */
export function passageLabel(p: PassageRef): string {
  const book = bookName(p.bookNumber) ?? `Book ${p.bookNumber}`;
  if (p.verseStart === null) return `${book} ${p.chapter}`;
  return p.verseEnd !== null && p.verseEnd !== p.verseStart ? `${book} ${p.chapter}:${p.verseStart}-${p.verseEnd}` : `${book} ${p.chapter}:${p.verseStart}`;
}
