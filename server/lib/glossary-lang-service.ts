// Glossary language terms, the part that touches the world: the real model call, the CSV and the batching.
// The prompts and reply handling are in glossary-lang-draft.ts (pure, unit-tested).
//
//   draftForNewRow  — right after "Add to glossary": fills Hindi/Tamil/Chinese and marks the row ai-draft.
//   reviewDrafts    — Settings "Review AI-drafted terms": a stronger model checks every ai-draft row and
//                     PROPOSES changes; nothing is written by it.
//   applyReview     — writes what the operator accepted (and marks the rows ai-reviewed).
//
// Never throws into a route for a model failure: draftForNewRow reports it, the review returns what it got.

import { client as openaiClient } from './openai';
import { withUsage } from './usage-meter';
import { timeoutSignal } from './llm/timeout';
import { describeProviderError } from './llm/provider-error';
import { readGlossaryFile, updateCsvRows, type CsvRowUpdate } from './glossary-file';
import { readGlossaryRecords, LANGUAGE_COLUMNS, STATUS_COLUMN, type GlossaryRecord } from './glossary-parse';
import { EXTRA_LISTENER_LANGUAGES, type ExtraListenerLang } from './listener-lang';
import { cleanTerm, draftTerms, reviewBatch, type ModelJson, type ReviewChange } from './glossary-lang-draft';
import { OPENAI_REVIEW_MODEL, OPENAI_TEXT_MODEL, openAiTuning, replaceRetiredModel } from '../../shared/openai-models';

export const DRAFT_MODEL = replaceRetiredModel(process.env.GLOSSARY_DRAFT_MODEL || OPENAI_TEXT_MODEL);
export const REVIEW_MODEL = replaceRetiredModel(process.env.GLOSSARY_REVIEW_MODEL || OPENAI_REVIEW_MODEL);
const REVIEW_BATCH = 20;
const REVIEW_CONCURRENCY = 3;
/** One review run never takes more rows than this (cost and time); press the button again for the rest. */
export const REVIEW_MAX_ROWS = 300;
const CALL_TIMEOUT_MS = 60_000;

/** The real model call: OpenAI with the server's key, JSON reply, booked on the 'glossary-terms' feature. */
export function openAiJson(model: string): ModelJson {
  return (system, user) => withUsage({ serviceId: 'unattributed', feature: 'glossary-terms' }, async () => {
    const response = await openaiClient().chat.completions.create(
      {
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        response_format: { type: 'json_object' },
        ...openAiTuning(model, 0.2),
      },
      { signal: timeoutSignal(CALL_TIMEOUT_MS) },
    );
    return response.choices[0]?.message?.content || '{}';
  });
}

const rowKey = (r: { nl: string; en: string; category: string }) => `${r.nl}\u0000${r.en}\u0000${r.category}`;
const hasTerms = (r: GlossaryRecord) => EXTRA_LISTENER_LANGUAGES.some(l => r.lang[l]);

export interface DraftOutcome { ok: boolean; terms: Partial<Record<ExtraListenerLang, string>>; error?: string }

/** Fills the language cells of a row just added to `csv` and marks it ai-draft. A file without language columns is left alone. */
export async function draftForNewRow(
  csv: string,
  row: { nl: string; en: string; category: string },
  call: ModelJson = openAiJson(DRAFT_MODEL),
): Promise<DraftOutcome> {
  try {
    const file = readGlossaryFile(csv, 'csv');
    const read = readGlossaryRecords(file.text);
    if (read.languageColumns.length === 0) return { ok: true, terms: {} };
    const record = read.records.find(r => rowKey(r) === rowKey(row));
    const terms = await draftTerms({ ...row, note: record?.note ?? '' }, call);
    if (Object.keys(terms).length === 0) return { ok: false, terms: {}, error: 'The model gave no usable Hindi, Tamil or Chinese term' };
    const set: Record<string, string> = { [STATUS_COLUMN]: 'ai-draft' };
    for (const l of EXTRA_LISTENER_LANGUAGES) set[LANGUAGE_COLUMNS[l]] = terms[l] ?? '';
    const result = updateCsvRows(csv, [{ match: row, set }]);
    if (result.updated === 0) return { ok: false, terms, error: 'The new row could not be found to add the terms' };
    return { ok: true, terms };
  } catch (err) {
    return { ok: false, terms: {}, error: describeProviderError(err, 'openai').message };
  }
}

export interface ReviewRowRef { nl: string; en: string; category: string }
export interface ReviewProposal extends ReviewRowRef { changes: ReviewChange[] }
export interface ReviewRun {
  /** The file version the run read; sent back to applyReview so a changed file is not overwritten. */
  mtimeMs: number;
  /** ai-draft rows that have terms (before the per-run cap). */
  draftRows: number;
  reviewed: number;
  /** Rows the model found fine. */
  okRows: ReviewRowRef[];
  proposals: ReviewProposal[];
  /** Rows sent but not answered usefully; they stay ai-draft. */
  unanswered: number;
  error?: string;
}

export function countDrafts(csv: string): number {
  const { records } = readGlossaryRecords(readGlossaryFile(csv, 'csv').text);
  return records.filter(r => r.status === 'ai-draft' && hasTerms(r)).length;
}

export async function reviewDrafts(csv: string, call: ModelJson = openAiJson(REVIEW_MODEL)): Promise<ReviewRun> {
  const file = readGlossaryFile(csv, 'csv');
  const drafts = readGlossaryRecords(file.text).records.filter(r => r.status === 'ai-draft' && hasTerms(r));
  const rows = drafts.slice(0, REVIEW_MAX_ROWS);
  const run: ReviewRun = { mtimeMs: file.mtimeMs, draftRows: drafts.length, reviewed: rows.length, okRows: [], proposals: [], unanswered: 0 };

  const batches: GlossaryRecord[][] = [];
  for (let i = 0; i < rows.length; i += REVIEW_BATCH) batches.push(rows.slice(i, i + REVIEW_BATCH));

  let next = 0;
  const worker = async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      try {
        const verdicts = await reviewBatch(batch, call);
        const answered = new Set<number>();
        for (const v of verdicts) {
          answered.add(v.index);
          const ref = { nl: batch[v.index].nl, en: batch[v.index].en, category: batch[v.index].category };
          if (v.changes.length === 0) run.okRows.push(ref);
          else run.proposals.push({ ...ref, changes: v.changes });
        }
        run.unanswered += batch.length - answered.size;
      } catch (err) {
        run.unanswered += batch.length;
        run.error ??= describeProviderError(err, 'openai').message;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(REVIEW_CONCURRENCY, batches.length) }, worker));
  return run;
}

export interface ReviewDecision extends ReviewRowRef {
  /** Language -> the term the operator accepted. Empty = keep the current terms. */
  accept: Partial<Record<ExtraListenerLang, string>>;
}

/** Writes the operator's decisions: accepted terms replace the cell, and every decided row becomes ai-reviewed. */
export function applyReview(csv: string, mtimeMs: number, decisions: ReviewDecision[]): { updated: number; notFound: number } {
  const updates: CsvRowUpdate[] = decisions.map(d => {
    const set: Record<string, string> = { [STATUS_COLUMN]: 'ai-reviewed' };
    for (const l of EXTRA_LISTENER_LANGUAGES) {
      const term = d.accept[l] !== undefined ? cleanTerm(l, d.accept[l]) : '';
      if (term) set[LANGUAGE_COLUMNS[l]] = term;
    }
    return { match: { nl: d.nl, en: d.en, category: d.category }, set };
  });
  return updateCsvRows(csv, updates, { expectedMtimeMs: mtimeMs });
}
