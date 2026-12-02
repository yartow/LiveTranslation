import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { openStatsDb, type StatsDb } from '../../server/lib/stats-db';
import type { UsageRow } from '../../server/lib/usage-meter';

const usage = (over: Partial<UsageRow> = {}): UsageRow => ({
  serviceId: 'svc', provider: 'openai', model: 'gpt-4o-mini', feature: 'translate', calls: 3,
  inputTokens: 300, outputTokens: 60, cachedInputTokens: 0, cacheWriteTokens: 0, audioInputTokens: 0, audioSeconds: 0, costUsd: 0.001, ...over,
});

let db: StatsDb;
beforeEach(() => { db = openStatsDb(':memory:'); });
afterEach(() => db.close());

describe('stats database', () => {
  it('creates the service row on first use and keeps untouched fields on update', () => {
    db.ensureService('svc', '2026-11-29');
    db.updateService('svc', { title: 'Hebrews 12', preacher: 'A. Preacher', preacherSource: 'typed', sermonSeconds: 1800, sermonWordsEn: 4200 });
    db.updateService('svc', { recordingSeconds: 3600 });
    const s = db.getService('svc')!;
    expect(s).toMatchObject({ id: 'svc', serviceDate: '2026-11-29', title: 'Hebrews 12', preacher: 'A. Preacher', preacherSource: 'typed', sermonSeconds: 1800, recordingSeconds: 3600, sermonWordsEn: 4200 });
    expect(s.sermonWordsNl).toBeNull();
    expect(db.getService('nope')).toBeNull();
  });

  it('replaces the tags on every analysis instead of adding to them', () => {
    db.ensureService('svc');
    db.replaceTags('svc', [{ kind: 'theme', value: 'perseverance', weight: 1 }, { kind: 'topic', value: 'faith', weight: 0.8 }]);
    db.replaceTags('svc', [{ kind: 'theme', value: 'grace', weight: 1 }]);
    expect(db.getTags('svc')).toEqual([{ kind: 'theme', value: 'grace', weight: 1 }]);
  });

  it('stores usage as absolute totals: a repeated flush changes nothing, a later one raises them', () => {
    db.saveUsage('svc', [usage()]);
    db.saveUsage('svc', [usage()]);
    expect(db.getUsage('svc')).toHaveLength(1);
    expect(db.getUsage('svc')[0]).toMatchObject({ calls: 3, inputTokens: 300 });
    db.saveUsage('svc', [usage({ calls: 5, inputTokens: 500, costUsd: 0.002 })]);
    expect(db.getUsage('svc')[0]).toMatchObject({ calls: 5, inputTokens: 500, costUsd: 0.002 });
    // an unknown price stays unknown rather than 0
    db.saveUsage('svc', [usage({ model: 'future-model', costUsd: null })]);
    expect(db.getUsage('svc').find(r => r.model === 'future-model')?.costUsd).toBeNull();
  });

  it('answers everything about one service in one call', () => {
    db.saveUsage('svc', [usage()]);
    db.replaceTags('svc', [{ kind: 'bible_book', value: 'hebrews', weight: 1 }]);
    const stats = db.getStats('svc');
    expect(stats.service?.id).toBe('svc');
    expect(stats.usage).toHaveLength(1);
    expect(stats.tags).toHaveLength(1);
  });

  it('migrates a file once and reopens it with the data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cttay-stats-'));
    try {
      const file = join(dir, 'nested', 'services.sqlite');
      const first = openStatsDb(file);
      first.updateService('svc', { title: 'kept' });
      first.close();
      const second = openStatsDb(file);
      expect(second.getService('svc')?.title).toBe('kept');
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
