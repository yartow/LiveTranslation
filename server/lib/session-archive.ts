// Append-only extras for a `dev:record` session folder (ASR_DEBUG_DIR, see chunk-transcription.ts): the
// translation log, the operator's edit log and browser errors. Every writer is a no-op when the archive is
// off or no recording has opened a folder yet, and never throws — debugging aids must not break a service.
//
// Nothing here stores API keys: callers pass the content of prompts/segments only.

import { appendFile, readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import { archiveEnabled, getCurrentArchiveDir } from './chunk-transcription';
import type { TranslationLogEntry } from './sermon-translate';
import type { ListenerTranslationLogEntry } from './listener-translate';

/** Appends `text` (already newline-terminated lines) to `<current session folder>/<fileName>`. */
export function appendToArchive(fileName: string, text: string): boolean {
  if (!archiveEnabled()) return false;
  const dir = getCurrentArchiveDir();
  if (!dir || !text) return false;
  appendFile(join(dir, fileName), text).catch(() => {});
  return true;
}

/**
 * Writes the page's on-screen segments to `<dir>/transcript.json`. A folder belongs to one page: a snapshot
 * from another one (say, the page after a reload, with a single new row) must not replace the service's transcript.
 */
export async function saveTranscriptSnapshot(dir: string, body: string): Promise<'saved' | 'invalid' | 'other-page'> {
  const sessionOf = (text: string): string | null => {
    try { const id = JSON.parse(text)?.sessionId; return typeof id === 'string' ? id : null; } catch { return null; }
  };
  const incoming = sessionOf(body);
  if (!incoming) return 'invalid';
  const file = join(dir, 'transcript.json');
  const stored = sessionOf(await readFile(file, 'utf8').catch(() => ''));
  if (stored && stored !== incoming) return 'other-page';
  await writeFile(file, body);
  return 'saved';
}

export function logTranslation(entry: TranslationLogEntry): void {
  appendToArchive('translations.jsonl', JSON.stringify(entry) + '\n');
}

/** An extra-language listener translation (English -> Hindi/Tamil/Chinese): same file as the sermon translations, told apart by its `lang` field. */
export function logListenerTranslation(entry: ListenerTranslationLogEntry): void {
  appendToArchive('translations.jsonl', JSON.stringify(entry) + '\n');
}
