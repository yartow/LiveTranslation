// The English transcript of a service as a markdown file on the operator's machine — written by
// POST /api/sermon/transcript-md each time the operator stops recording (and on later edits), see
// client/src/hooks/useTranscriptSave.ts. One file per page session, overwritten in place:
// TRANSCRIPT_DIR/YYYY-MM-DD-<sessionId>.md (default <repo>/data/transcripts, gitignored via data/*).
//
// The client names only the session id, never a path: it is checked against a strict pattern, so the
// write cannot leave TRANSCRIPT_DIR.

import fs from 'fs/promises';
import path from 'path';
import { DATA_DIR } from './app-root';
import { DEFAULT_SUMMARY_SIZE, SUMMARY_SIZES, type SummarySize } from '../../shared/summary-size';

const DEFAULT_DIR = path.join(DATA_DIR, 'transcripts');
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Read fresh on every call so tests can point it elsewhere. */
export function transcriptDir(): string {
  return process.env.TRANSCRIPT_DIR ? path.resolve(process.env.TRANSCRIPT_DIR) : DEFAULT_DIR;
}

export function isValidSessionId(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID.test(id);
}

// --- Reading transcripts back, and their summaries (sermon-summary.ts) -----------------------------

const TRANSCRIPT_NAME = /^\d{4}-\d{2}-\d{2}-[A-Za-z0-9_-]{1,64}\.md$/;
// Medium keeps the original suffix, so summaries made before there were sizes count as medium.
const SUMMARY_SUFFIXES: Record<SummarySize, string> = {
  small: '-summary-small.md',
  medium: '-summary.md',
  large: '-summary-large.md',
};
const PREVIEW_CHARS = 160;

/** A transcript's file name — never a path, and never a summary. */
export function isTranscriptName(name: unknown): name is string {
  return typeof name === 'string' && TRANSCRIPT_NAME.test(name) && !Object.values(SUMMARY_SUFFIXES).some(suffix => name.endsWith(suffix));
}

function summaryPath(name: string, size: SummarySize): string {
  if (!isTranscriptName(name)) throw new Error('invalid transcript name');
  return path.join(transcriptDir(), name.slice(0, -'.md'.length) + SUMMARY_SUFFIXES[size]);
}

export interface TranscriptInfo {
  name: string;
  size: number;
  /** ISO time the file was last written. */
  modified: string;
  /** The first words after the header. */
  preview: string;
  /** The sizes a summary has been saved in. */
  summaries: SummarySize[];
}

function preview(markdown: string): string {
  const rule = markdown.indexOf('\n---\n');
  const body = rule >= 0 ? markdown.slice(rule + 5) : markdown;
  return body.replace(/^[#>\s]+/gm, '').replace(/\s+/g, ' ').trim().slice(0, PREVIEW_CHARS);
}

/** Newest first (the name starts with the date, and session ids grow with time). */
export async function listTranscripts(): Promise<TranscriptInfo[]> {
  const dir = transcriptDir();
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const names = files.filter(isTranscriptName).sort().reverse();
  const present = new Set(files);
  return Promise.all(names.map(async name => {
    const file = path.join(dir, name);
    const [stat, text] = await Promise.all([fs.stat(file), fs.readFile(file, 'utf8')]);
    return {
      name, size: stat.size, modified: stat.mtime.toISOString(), preview: preview(text),
      summaries: SUMMARY_SIZES.filter(size => present.has(path.basename(summaryPath(name, size)))),
    };
  }));
}

/** null when there is no such file. */
async function readOrNull(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function readTranscript(name: string): Promise<string | null> {
  if (!isTranscriptName(name)) throw new Error('invalid transcript name');
  return readOrNull(path.join(transcriptDir(), name));
}

export async function readSummary(name: string, size: SummarySize = DEFAULT_SUMMARY_SIZE): Promise<{ file: string; summary: string } | null> {
  const file = summaryPath(name, size);
  const summary = await readOrNull(file);
  return summary === null ? null : { file, summary };
}

export class SummaryExistsError extends Error {}

/** Writes the summary beside transcript `name`; an existing one is only replaced with `overwrite`. */
export async function saveSummary(
  name: string, markdown: string, overwrite: boolean, size: SummarySize = DEFAULT_SUMMARY_SIZE,
): Promise<string> {
  const file = summaryPath(name, size);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, markdown, 'utf8');
  try {
    if (overwrite) await fs.rename(tmp, file);
    else await fs.link(tmp, file); // fails instead of replacing a summary written in the meantime
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new SummaryExistsError('A summary already exists');
    throw err;
  } finally {
    await fs.rm(tmp, { force: true });
  }
  return file;
}

// --- Saving the transcript -------------------------------------------------------------------------

function localDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Writes `markdown` for `sessionId` and returns the file's path. A session that already has a file
 * keeps it (a sermon running past midnight, or saved again the next morning, stays one file).
 */
export async function saveTranscript(sessionId: string, markdown: string, now: Date = new Date()): Promise<string> {
  if (!isValidSessionId(sessionId)) throw new Error('invalid session id');
  const dir = transcriptDir();
  await fs.mkdir(dir, { recursive: true });
  const suffix = `-${sessionId}.md`;
  const existing = (await fs.readdir(dir)).find(f => f.endsWith(suffix) && /^\d{4}-\d{2}-\d{2}-/.test(f));
  const file = path.join(dir, existing ?? `${localDate(now)}${suffix}`);
  // Write-then-rename, so a reader (or a crash mid-write) never sees half a file.
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, markdown, 'utf8');
  await fs.rename(tmp, file);
  return file;
}
