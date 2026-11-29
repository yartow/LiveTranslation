import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findAppRoot, DATA_DIR } from '../../server/lib/app-root.js';
import { getGlossaryDir } from '../../server/lib/glossary-file.js';
import { transcriptDir } from '../../server/lib/transcript-file.js';

const REPO = path.resolve(import.meta.dirname, '..', '..');
let app: string;

beforeAll(() => {
  app = mkdtempSync(path.join(tmpdir(), 'app-root-'));
  writeFileSync(path.join(app, 'package.json'), '{}');
  mkdirSync(path.join(app, 'server', 'lib'), { recursive: true });
  mkdirSync(path.join(app, 'dist'));
});
afterAll(() => rmSync(app, { recursive: true, force: true }));

describe('findAppRoot', () => {
  it('finds the same folder from the source layout and from the build', () => {
    expect(findAppRoot(path.join(app, 'server', 'lib'))).toBe(app);
    expect(findAppRoot(path.join(app, 'dist'))).toBe(app);
  });

  it('puts the default data folders inside the project', () => {
    expect(DATA_DIR).toBe(path.join(REPO, 'data'));
    const saved = { g: process.env.GLOSSARY_DIR, t: process.env.TRANSCRIPT_DIR };
    delete process.env.GLOSSARY_DIR;
    delete process.env.TRANSCRIPT_DIR;
    try {
      expect(getGlossaryDir()).toBe(path.join(REPO, 'data'));
      expect(transcriptDir()).toBe(path.join(REPO, 'data', 'transcripts'));
    } finally {
      if (saved.g !== undefined) process.env.GLOSSARY_DIR = saved.g;
      if (saved.t !== undefined) process.env.TRANSCRIPT_DIR = saved.t;
    }
  });
});
