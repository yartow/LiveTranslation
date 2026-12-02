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

const WORD_NUMBERS: Record<string, string> = { first: '1', second: '2', third: '3', i: '1', ii: '2', iii: '3' };

/** One spelling of a book name, reduced to a comparable key: "The Second Book of Kings" and "2nd kings" both become "2 kings". */
const key = (raw: string): string => {
  let k = raw.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  k = k.replace(/^the\s+/, '').replace(/^(?:(first|second|third)\s+)?book\s+of\s+(?:the\s+)?/, (_m, w?: string) => (w ? `${WORD_NUMBERS[w]} ` : ''));
  k = k.replace(/^(first|second|third|iii|ii|i)\s+(?=[a-z])/, (_m, w: string) => `${WORD_NUMBERS[w]} `); // "First Corinthians", "II Kings"
  k = k.replace(/^(\d)\s*(?:st|nd|rd)\s+/, '$1 '); // "1st John"
  k = k.replace(/\s+(?:of\s+)?(?:the\s+)?(?:apostles|prophet|jesus christ)$/, ''); // "Acts of the Apostles", "Revelation of Jesus Christ"
  return k.replace(/^the\s+/, '');
};

const BY_KEY = new Map<string, number>(BIBLE_BOOK_NAMES.map((name, i) => [key(name), i + 1]));

/** "romans", "Psalm", "1st John", "II Kings", "First Corinthians", "The Book of Psalms" -> the book number 1..66, or null. */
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

/** Chapters per book (Protestant canon, 1,189 in all), so a chapter that does not exist ("Obadiah 50") is refused. */
export const CHAPTER_COUNTS: readonly number[] = [
  50, 40, 27, 36, 34, 24, 21, 4, 31, 24, 22, 25, 29, 36, 10, 13, 10, 42, 150, 31,
  12, 8, 66, 52, 5, 48, 12, 14, 3, 9, 1, 4, 7, 3, 3, 3, 2, 14, 4, 28,
  16, 24, 21, 28, 16, 16, 13, 6, 6, 4, 4, 5, 3, 6, 4, 3, 1, 13, 5, 5,
  3, 5, 1, 1, 1, 22,
];

/** Whether the book has that chapter. */
export function chapterExists(bookNumber: number, chapter: number): boolean {
  const count = CHAPTER_COUNTS[bookNumber - 1];
  return count !== undefined && Number.isInteger(chapter) && chapter >= 1 && chapter <= count;
}
