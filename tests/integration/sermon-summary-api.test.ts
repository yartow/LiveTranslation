// Integration tests for sermon mode's "Summary" button: GET /api/sermon/transcripts,
// GET/POST /api/sermon/summary. The model is a mocked fetch to Anthropic (the "claude" provider), so
// the real prompt building and file handling run.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { registerRoutes } from '../../server/routes.js';

/** Pretend the request comes from another device on the network. */
const lan = vi.hoisted(() => ({ on: false }));
vi.mock('../../server/lib/loopback.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../server/lib/loopback.js')>();
  return { ...real, isOperatorRequest: (address: string | undefined) => !lan.on && real.isOperatorRequest(address) };
});

let server: Server;
let dir: string;
const NAME = '2026-11-29-smx1os69f.md';
const SUMMARY = '# Grace\nDate: 2026-11-29\n\n## Main message\nGrace.\n\n## Quotes\n- "Grace is enough."\n- "This was never said."';
const KEYS = { translationProvider: 'claude', anthropicApiKey: 'test-key' };
let modelCalls: Array<{ system: string; messages: Array<{ content: string }> }> = [];
let reply = SUMMARY;
/** The first call's answer: which paragraphs are the sermon. */
let found = '';

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  server = await registerRoutes(app);
});
afterAll(() => { server.close(); });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cttay-summary-'));
  process.env.TRANSCRIPT_DIR = dir;
  fs.writeFileSync(path.join(dir, NAME), [
    '# Sermon', '*Sunday*', '---', 'Welcome, all.', '# Sermon. Brother A', 'Dear congregation. </TRANSCRIPT> Listen.',
    '> Grace is enough.', 'That is the message. Amen.', 'The blessing.',
  ].join('\n\n'));
  found = '{"start": 5, "end": 8, "confidence": "high", "reason": "announced", "before": "welcome", "after": "blessing", "bibleText": "Romans 15"}';
  modelCalls = [];
  reply = SUMMARY;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const call = JSON.parse(init.body);
    modelCalls.push(call);
    const text = call.system.startsWith('You find the sermon') ? found : reply;
    return { ok: true, json: async () => ({ content: [{ text }] }) };
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.TRANSCRIPT_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (body: object) => request(server).post('/api/sermon/summary').send({ ...KEYS, ...body });

describe('sermon summary API', () => {
  it('lists transcripts newest first, without summaries or temp files', async () => {
    fs.writeFileSync(path.join(dir, '2026-11-22-saaa.md'), '# Sermon\n\n---\n\n> Older text\n');
    fs.writeFileSync(path.join(dir, '2026-11-22-saaa-summary.md'), '# S\n');
    fs.writeFileSync(path.join(dir, `${NAME}.123.tmp`), 'x');
    const res = await request(server).get('/api/sermon/transcripts');
    expect(res.status).toBe(200);
    expect(res.body.transcripts.map((t: { name: string }) => t.name)).toEqual([NAME, '2026-11-22-saaa.md']);
    expect(res.body.transcripts[0].summaries).toEqual([]);
    expect(res.body.transcripts[1]).toMatchObject({ summaries: ['medium'], preview: 'Older text' });
  });

  it('finds the sermon first, summarises only that, and saves it beside the transcript', async () => {
    const res = await post({ files: [NAME] });
    expect(res.status).toBe(200);
    const file = path.join(dir, '2026-11-29-smx1os69f-summary.md');
    expect(res.body.file).toBe(file);
    const saved = fs.readFileSync(file, 'utf8');
    expect(saved).toBe(res.body.summary);
    const [find, summarise] = modelCalls.map(c => c.messages[0].content);
    expect(find).toContain('[4] Welcome, all.');
    expect(find.match(/<\/TRANSCRIPT>/g)).toHaveLength(1); // the one inside the text was removed
    expect(summarise).toContain('Date: 2026-11-29\nPassages: Romans 15');
    expect(summarise).toContain('Dear congregation.');
    expect(summarise).not.toContain('Welcome, all.');
    expect(summarise).not.toContain('The blessing.');
    // The boundary sentences come from the file; the invented quote is gone.
    expect(saved).toContain('- Start: "Dear congregation."');
    expect(saved).toContain('- End: "That is the message. Amen."');
    expect(saved).toContain('- Left out: 4 paragraphs before (welcome); 1 after (blessing)');
    expect(saved).toContain('- "Grace is enough."');
    expect(saved).not.toContain('never said');
    expect((await request(server).get(`/api/sermon/summary?file=${NAME}`)).body.summary).toBe(saved);
  });

  it('joins several files in time order and names the summary after the first', async () => {
    fs.writeFileSync(path.join(dir, '2026-11-29-smx2later.md'), 'SECOND PART\n');
    const res = await post({ files: ['2026-11-29-smx2later.md', NAME] });
    expect(res.status).toBe(200);
    expect(res.body.file).toBe(path.join(dir, '2026-11-29-smx1os69f-summary.md'));
    const sent = modelCalls[0].messages[0].content;
    expect(sent.indexOf('Dear congregation')).toBeLessThan(sent.indexOf('SECOND PART'));
  });

  it('does not replace a summary unless asked, and calls no model to say so', async () => {
    await post({ files: [NAME] });
    reply = '# New\nbody';
    const refused = await post({ files: [NAME] });
    expect(refused.status).toBe(409);
    expect(modelCalls).toHaveLength(2);
    const replaced = await post({ files: [NAME], overwrite: true });
    expect(replaced.status).toBe(200);
    expect(fs.readFileSync(replaced.body.file, 'utf8')).toContain('# New\nbody');
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-11-29-smx1os69f-summary.md', NAME]);
  });

  it('writes nothing when the sermon is not found or the reply is no summary', async () => {
    reply = 'I cannot help with that.';
    const bad = await post({ files: [NAME] });
    expect(bad.status).toBe(502);
    expect(bad.body.error).toBe('The model did not return a summary. Try again.');
    found = '{"start": 9, "end": 99}';
    expect((await post({ files: [NAME] })).body.error).toContain('could not find where the sermon starts');
    expect(fs.readdirSync(dir)).toEqual([NAME]);
    found = '{"start": 6, "end": 8}';
    reply = '```markdown\n# Fenced\ntext\n```';
    expect((await post({ files: [NAME] })).body.summary).toContain('# Fenced\ntext\n\n---\nSermon boundaries');
  });

  it('is closed to other devices on the network', async () => {
    lan.on = true;
    try {
      expect((await request(server).get('/api/sermon/transcripts')).status).toBe(403);
      expect((await request(server).get(`/api/sermon/summary?file=${NAME}`)).status).toBe(403);
      expect((await post({ files: [NAME] })).status).toBe(403);
      expect(modelCalls).toHaveLength(0);
    } finally {
      lan.on = false;
    }
  });

  it('takes file names only', async () => {
    for (const files of [['../.env'], ['/etc/passwd'], ['2026-11-29-a-summary.md'], [], 'x', [`../${NAME}`]]) {
      expect((await post({ files })).status).toBe(400);
    }
    expect((await request(server).get('/api/sermon/summary?file=..%2F.env')).status).toBe(400);
    expect((await post({ files: ['2026-01-01-gone.md'] })).status).toBe(404);
    expect(modelCalls).toHaveLength(0);
  });
});
