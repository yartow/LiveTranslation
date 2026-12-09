// Filesystem sandbox for the sermon-mode glossary files. The client picks a
// FILENAME (never a path) from Settings; the server resolves it against a
// server-configured base directory and refuses to read anything outside it.
// This is the deliberate resolution to a real tension: the spec wants
// client-editable file paths, but a client-supplied absolute path that the
// server reads and embeds into an LLM prompt is an arbitrary-file-disclosure
// vector. See the plan doc §"Path safety".

import path from 'node:path';
import fs from 'node:fs';
import { parseCsv } from './csv-parse';
import { DATA_DIR } from './app-root';

export const MAX_GLOSSARY_BYTES = 512 * 1024;

/** Not cached at module scope (deliberately) — reads process.env fresh each call so tests can stub GLOSSARY_DIR without a module reset. */
export function getGlossaryDir(): string {
  const envDir = process.env.GLOSSARY_DIR;
  return envDir ? path.resolve(envDir) : DATA_DIR;
}

export type GlossaryKind = 'csv' | 'md';

// Real filenames in this repo contain spaces, digits, parens, and Latin-1
// Supplement/Extended-A letters (Statenvertaling diacritics) — allow those,
// nothing else. No path separators, no NUL, no leading dot (hidden files).
// No `u` flag — this project's tsconfig has no explicit `target`, which
// defaults low enough that tsc rejects the `u` regex flag. Literal Unicode
// character-range members (not \p{} property escapes, which do need `u`)
// work fine without it for BMP text like this.
const SAFE_NAME_RE = /^[\w .()'À-ɏ-]+$/;
const MAX_NAME_LEN = 128;

export function isSafeGlossaryName(name: string, kind: GlossaryKind): boolean {
  if (typeof name !== 'string' || !name || name.length > MAX_NAME_LEN) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) return false;
  if (name.startsWith('.')) return false;
  if (!SAFE_NAME_RE.test(name)) return false;
  const ext = kind === 'csv' ? '.csv' : '.md';
  return name.toLowerCase().endsWith(ext);
}

/** Throws on any unsafe or out-of-sandbox name — callers must catch. */
export function resolveGlossaryPath(name: string, kind: GlossaryKind): string {
  if (!isSafeGlossaryName(name, kind)) {
    throw new Error(`Unsafe glossary filename: ${name}`);
  }
  const dir = getGlossaryDir();
  const resolved = path.resolve(dir, name);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error(`Glossary filename escapes the glossary directory: ${name}`);
  }
  return resolved;
}

export interface GlossaryFileContent {
  text: string;
  mtimeMs: number;
  bytes: number;
}

/** Throws on missing file, non-file, oversize file, or an unsafe name. */
export function readGlossaryFile(name: string, kind: GlossaryKind): GlossaryFileContent {
  const p = resolveGlossaryPath(name, kind);
  const stat = fs.statSync(p);
  if (!stat.isFile()) throw new Error(`Not a file: ${name}`);
  if (stat.size > MAX_GLOSSARY_BYTES) throw new Error(`Glossary file too large: ${name} (${stat.size} bytes, max ${MAX_GLOSSARY_BYTES})`);
  return { text: fs.readFileSync(p, 'utf8'), mtimeMs: stat.mtimeMs, bytes: stat.size };
}

/** Never throws — returns empty lists if the directory is missing or unreadable. */
export function listGlossaryFiles(): { csv: string[]; md: string[] } {
  try {
    const entries = fs.readdirSync(getGlossaryDir(), { withFileTypes: true });
    const csv = entries.filter(e => e.isFile() && e.name.toLowerCase().endsWith('.csv')).map(e => e.name).sort();
    const md = entries.filter(e => e.isFile() && e.name.toLowerCase().endsWith('.md')).map(e => e.name).sort();
    return { csv, md };
  } catch {
    return { csv: [], md: [] };
  }
}

/** Never throws — returns null if the file is missing, unsafe, or unreadable. */
export function statGlossaryFile(name: string, kind: GlossaryKind): number | null {
  try {
    return fs.statSync(resolveGlossaryPath(name, kind)).mtimeMs;
  } catch {
    return null;
  }
}

/** RFC4180 quoting: wrap in quotes (doubling inner quotes) only when the field needs it. */
export function csvQuote(field: string): string {
  return /[",\r\n]/.test(field) ? `"${field.replace(/"/g, '""')}"` : field;
}

/** How many columns the first line of an open CSV has (0 when it cannot be read). */
function headerWidth(fd: number, size: number): number {
  const buf = Buffer.alloc(Math.min(size, 4096));
  fs.readSync(fd, buf, 0, buf.length, 0);
  const line = buf.toString('utf8').replace(/^\uFEFF/, '').split('\n')[0].replace(/\r$/, '');
  return line ? parseCsv(line)[0]?.length ?? 0 : 0;
}

/**
 * Appends one row to a glossary-directory CSV. The ONLY write path into
 * GLOSSARY_DIR — append-only, sandboxed by resolveGlossaryPath, and it
 * refuses to grow a file past MAX_GLOSSARY_BYTES (the read cap), so a file we
 * wrote can never become unreadable by us. A missing file is created with
 * `header` first. Fields must already be sanitized by the caller (single-line,
 * length-capped). Throws on an unsafe name, a full file, or an I/O error.
 */
export function appendCsvRow(name: string, fields: string[], header?: string[]): void {
  const p = resolveGlossaryPath(name, 'csv');

  let prefix = '';
  let size = 0;
  let width = Math.max(fields.length, header?.length ?? 0);
  if (fs.existsSync(p)) {
    const stat = fs.statSync(p);
    if (!stat.isFile()) throw new Error(`Not a file: ${name}`);
    size = stat.size;
    if (size > 0) {
      const fd = fs.openSync(p, 'r');
      try {
        const last = Buffer.alloc(1);
        fs.readSync(fd, last, 0, 1, size - 1);
        if (last[0] !== 0x0a) prefix = '\n';
        width = Math.max(fields.length, headerWidth(fd, size));
      } finally {
        fs.closeSync(fd);
      }
    }
  } else if (header) {
    prefix = header.map(csvQuote).join(',') + '\n';
  }
  // A file with extra columns (the language columns of the listener glossary) keeps every row as wide as its header.
  const padded = fields.concat(new Array<string>(Math.max(0, width - fields.length)).fill(''));
  const row = padded.map(csvQuote).join(',') + '\n';

  const chunk = prefix + row;
  if (size + Buffer.byteLength(chunk) > MAX_GLOSSARY_BYTES) {
    throw new Error(`Glossary file would exceed ${MAX_GLOSSARY_BYTES} bytes: ${name}`);
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, chunk, 'utf8');
}

/** Splits CSV text into its physical records (a quoted newline does not end one); each chunk keeps its own line ending. */
function splitCsvRecords(text: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') inQuotes = !inQuotes; // "" inside a quoted field toggles twice: net no change
    else if (c === '\n' && !inQuotes) {
      chunks.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

export interface CsvRowUpdate {
  /** The row to change: Dutch + English + category, compared exactly (these are what the operator sees). */
  match: { nl: string; en: string; category: string };
  /** Header name -> new value. A name the header lacks is added as a new last column. */
  set: Record<string, string>;
}

export interface CsvUpdateResult { updated: number; notFound: number }

/**
 * Changes cells of existing rows in a glossary-directory CSV. The second write path into GLOSSARY_DIR
 * (the first is appendCsvRow): same sandbox, same size cap, fields must already be sanitised by the caller.
 * Only the touched rows (and the header, when a column is added) are re-serialised — every other record
 * stays byte-for-byte, including hand-edited rows the parser has to repair. Written to a temp file and
 * renamed, so a crash never leaves half a glossary. When `expectedMtimeMs` is given and the file has
 * changed since, nothing is written (the caller read an older version).
 */
export function updateCsvRows(name: string, updates: CsvRowUpdate[], opts: { expectedMtimeMs?: number } = {}): CsvUpdateResult {
  const p = resolveGlossaryPath(name, 'csv');
  const stat = fs.statSync(p);
  if (!stat.isFile()) throw new Error(`Not a file: ${name}`);
  if (stat.size > MAX_GLOSSARY_BYTES) throw new Error(`Glossary file too large: ${name}`);
  if (opts.expectedMtimeMs !== undefined && stat.mtimeMs !== opts.expectedMtimeMs) {
    throw new Error('The glossary file changed while it was being reviewed — run the review again');
  }

  let text = fs.readFileSync(p, 'utf8');
  const bom = text.startsWith('﻿') ? '﻿' : '';
  if (bom) text = text.slice(1);
  const chunks = splitCsvRecords(text);
  if (chunks.length === 0) return { updated: 0, notFound: updates.length };

  const eol = (chunk: string) => (chunk.endsWith('\r\n') ? '\r\n' : chunk.endsWith('\n') ? '\n' : '');
  const body = (chunk: string) => chunk.slice(0, chunk.length - eol(chunk).length);

  const header = (parseCsv(body(chunks[0]))[0] ?? []).map(f => f.trim());
  const wanted = new Set(updates.flatMap(u => Object.keys(u.set)));
  const added = Array.from(wanted).filter(n => !header.includes(n));
  const fullHeader = header.concat(added);

  let notFound = 0;
  let updated = 0;
  const remaining = new Set(updates.map((_, i) => i));
  const out = chunks.map((chunk, idx) => {
    if (idx === 0) return chunk;
    const fields = parseCsv(body(chunk))[0];
    if (!fields || fields.length > header.length) return chunk; // malformed row: never touched
    const hit = updates.findIndex((u, i) =>
      remaining.has(i) && fields[0] === u.match.nl && fields[1] === u.match.en && (fields[2] ?? '').trim() === u.match.category);
    if (hit === -1) return chunk;
    remaining.delete(hit);
    const row = fields.concat(new Array<string>(fullHeader.length - fields.length).fill(''));
    for (const [col, value] of Object.entries(updates[hit].set)) row[fullHeader.indexOf(col)] = value;
    updated++;
    return row.map(csvQuote).join(',') + (eol(chunk) || '\n');
  });
  notFound = remaining.size;
  if (updated === 0) return { updated: 0, notFound };

  if (added.length > 0) {
    out[0] = body(chunks[0]) + added.map(n => ',' + csvQuote(n)).join('') + (eol(chunks[0]) || '\n');
  }
  // A last record without a line ending gets one if a row is appended after it — only the last chunk can lack it.
  const result = bom + out.join('');
  if (Buffer.byteLength(result) > MAX_GLOSSARY_BYTES) {
    throw new Error(`Glossary file would exceed ${MAX_GLOSSARY_BYTES} bytes: ${name}`);
  }
  const tmp = `${p}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, result, 'utf8');
    fs.renameSync(tmp, p);
  } finally {
    if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
  }
  return { updated, notFound };
}
