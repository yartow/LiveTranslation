import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { saveTranscriptSnapshot } from '../../server/lib/session-archive';

describe('saveTranscriptSnapshot', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'snapshot-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const snapshot = (sessionId: string, n: number) => JSON.stringify({ sessionId, segments: Array(n).fill({}) });
  const stored = () => readFileSync(join(dir, 'transcript.json'), 'utf8');

  it('writes and updates the snapshot of the same page', async () => {
    expect(await saveTranscriptSnapshot(dir, snapshot('a', 1))).toBe('saved');
    expect(await saveTranscriptSnapshot(dir, snapshot('a', 2))).toBe('saved');
    expect(stored()).toBe(snapshot('a', 2));
  });

  it('keeps it when another page posts into the folder', async () => {
    await saveTranscriptSnapshot(dir, snapshot('a', 3));
    expect(await saveTranscriptSnapshot(dir, snapshot('b', 1))).toBe('other-page');
    expect(stored()).toBe(snapshot('a', 3));
  });

  it('refuses a body that is not a snapshot', async () => {
    expect(await saveTranscriptSnapshot(dir, 'hello')).toBe('invalid');
    expect(await saveTranscriptSnapshot(dir, '{}')).toBe('invalid');
  });
});
