// The pure part of `npm run eval:listener` (no files, no network), so it is unit-tested.

export const SEVERITY_WEIGHT = { minor: 1, major: 5, critical: 10 } as const;
export type Severity = keyof typeof SEVERITY_WEIGHT;
export const ERROR_TYPES = ['meaning', 'omission-or-addition', 'unnatural', 'register', 'church-term', 'grammar'] as const;

export interface Item {
  id: string;
  text: string;
  /** The English rows just before it, as the app sends them for context. */
  before: string[];
}

export interface JudgedError { type: string; severity: Severity; quote: string; explanation: string }

/** The rows of a saved transcript (`data/transcripts/*.md`): the blocks after the `---` that closes the header. */
export function transcriptRows(markdown: string): string[] {
  const at = markdown.indexOf('\n---\n');
  const body = at < 0 ? markdown : markdown.slice(at + 5);
  return body
    .split(/\n\s*\n/)
    .map(block => block.replace(/\\\n/g, '\n').replace(/^\s*(#{1,6}|>)\s?/gm, '').replace(/\*\*/g, '').trim())
    .filter(Boolean);
}

export const wordCount = (text: string): number => (text.match(/\S+/g) ?? []).length;

/** A small seeded generator (mulberry32): the same seed always picks and orders the same way. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(values: readonly T[], random: () => number): T[] {
  const out = values.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const DOCTRINE = /\b(grace|mercy|righteous(ness)?|salvation|faith|sin(s|ners?)?|covenant|repent(ance)?|gospel|justif\w+|sanctif\w+|atonement|redeem\w*|redemption|glory|holy|cross|resurrection)\b/i;
const MIN_WORDS = 6;

/**
 * `n` rows to test: a third the longest, a third about doctrine, the rest random. Returned in reading
 * order, each with the two rows before it.
 */
export function selectItems(files: Array<{ name: string; rows: string[] }>, n: number, seed = 1): Item[] {
  const all: Item[] = [];
  for (const f of files) {
    f.rows.forEach((text, i) => {
      if (wordCount(text) >= MIN_WORDS) all.push({ id: `${f.name}#${i}`, text, before: f.rows.slice(Math.max(0, i - 2), i) });
    });
  }
  const random = seededRandom(seed);
  const picked = new Set<Item>();
  const take = (pool: Item[], count: number) => {
    for (const item of pool) {
      if (count <= 0 || picked.size >= n) return;
      if (!picked.has(item)) { picked.add(item); count--; }
    }
  };
  const third = Math.ceil(n / 3);
  const longest = all.slice().sort((a, b) => wordCount(b.text) - wordCount(a.text)).slice(0, third * 4);
  take(shuffle(longest, random), third);
  take(shuffle(all.filter(i => DOCTRINE.test(i.text)), random), third);
  take(shuffle(all, random), n);
  return all.filter(i => picked.has(i));
}

/** A translation broken on purpose (its second half is missing), to see whether the judge notices. */
export function damage(translation: string): string {
  const words = translation.split(/\s+/);
  return words.slice(0, Math.max(1, Math.floor(words.length / 2))).join(' ');
}

export const penalty = (errors: readonly JudgedError[]): number =>
  errors.reduce((sum, e) => sum + (SEVERITY_WEIGHT[e.severity] ?? 0), 0);

/** Weighted errors per 1,000 English words (minor 1, major 5, critical 10). Lower is better. */
export const per1000 = (totalPenalty: number, words: number): number => (words ? (1000 * totalPenalty) / words : 0);

export const LABELS = 'ABCDEFGH';

export const JUDGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['versions'],
  properties: {
    versions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'errors'],
        properties: {
          label: { type: 'string' },
          errors: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'severity', 'quote', 'explanation'],
              properties: {
                type: { type: 'string', enum: [...ERROR_TYPES] },
                severity: { type: 'string', enum: Object.keys(SEVERITY_WEIGHT) },
                quote: { type: 'string', description: 'The words in the translation that are wrong, or the English words left out.' },
                explanation: { type: 'string', description: 'One sentence in English.' },
              },
            },
          },
        },
      },
    },
  },
};

export function judgeSystemPrompt(language: string): string {
  return [
    `You are a native ${language} speaker and an experienced translator of Christian sermons. Listeners read these translations on their phones during a church service.`,
    `Judge each translation of the English line on its own. List every real error: wrong meaning, something left out or added, ${language} that a native speaker would not say (including English word order and word-for-word idioms), wrong register (disrespectful or needlessly archaic), a wrong church term, or a grammar or spelling mistake.`,
    'Severity: "critical" = the listener gets a wrong or opposite message or cannot understand it; "major" = clearly wrong or hard to read; "minor" = noticeably off but understood.',
    'Do not report matters of taste: two good translations may differ. A translation without errors gets an empty list. <BEFORE> is context only.',
  ].join('\n');
}

export function judgeUserMessage(item: Item, versions: string[]): string {
  const before = item.before.length ? `<BEFORE>\n${item.before.join('\n')}\n</BEFORE>\n` : '';
  return `${before}<ENGLISH>\n${item.text}\n</ENGLISH>\n` +
    versions.map((v, i) => `<TRANSLATION label="${LABELS[i]}">\n${v}\n</TRANSLATION>`).join('\n');
}

/** One error list per version, in the order given to `judgeUserMessage`; throws when a label is missing. */
export function parseVerdict(json: string, count: number): JudgedError[][] {
  const data = JSON.parse(json) as { versions?: Array<{ label?: string; errors?: JudgedError[] }> };
  return Array.from({ length: count }, (_, i) => {
    const found = data.versions?.find(v => v.label?.trim().toUpperCase() === LABELS[i]);
    if (!found || !Array.isArray(found.errors)) throw new Error(`The verdict has no version ${LABELS[i]}`);
    return found.errors;
  });
}

export interface SheetRow { english: string; a: string; b: string }

/** The blind sheet for a native reader plus the key that says which run each letter was. */
export function buildSheet(
  rows: Array<{ english: string; first: string; second: string }>,
  names: [string, string],
  seed = 1,
): { sheet: string; key: string } {
  const random = seededRandom(seed);
  const key: string[] = [];
  const parts = rows.map((r, i) => {
    const swap = random() < 0.5;
    key.push(`${i + 1}. A = ${names[swap ? 1 : 0]} · B = ${names[swap ? 0 : 1]}`);
    return `## ${i + 1}\n\n${r.english}\n\n**A.** ${swap ? r.second : r.first}\n\n**B.** ${swap ? r.first : r.second}\n\nBetter: A / B / same\n\nWhat is wrong: \n`;
  });
  const intro = '# Which Tamil is better?\n\nEach number has one English line and two Tamil translations. Circle the better one and note what is wrong. There is no time limit, and you may skip lines.\n';
  return { sheet: `${intro}\n${parts.join('\n')}`, key: `# Key (keep this to yourself)\n\n${key.join('\n')}\n` };
}
