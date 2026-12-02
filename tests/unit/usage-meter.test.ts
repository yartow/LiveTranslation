import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  withUsage, recordFromOpenAiBody, recordAnthropicUsage, usageFor, totalsFor, takeDirtyServices,
  cleanServiceId, meteredFetch, resetUsageForTests, UNATTRIBUTED,
} from '../../server/lib/usage-meter';
import { estimateCostUsd, priceFor } from '../../server/lib/llm/prices';

beforeEach(() => resetUsageForTests());
afterEach(() => vi.unstubAllGlobals());

describe('service ids', () => {
  it('accepts page session ids and refuses anything else', () => {
    expect(cleanServiceId('s-123_ab')).toBe('s-123_ab');
    expect(cleanServiceId('../etc')).toBe(UNATTRIBUTED);
    expect(cleanServiceId(undefined)).toBe(UNATTRIBUTED);
    expect(cleanServiceId('x'.repeat(65))).toBe(UNATTRIBUTED);
  });
});

describe('recording usage', () => {
  it('books an OpenAI chat answer on the service of the surrounding context', () => {
    withUsage({ serviceId: 'svc1', feature: 'translate' }, () => {
      recordFromOpenAiBody('openai', { model: 'gpt-4o-mini-2024-07-18', usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } } });
    });
    const [row] = usageFor('svc1');
    expect(row).toMatchObject({ provider: 'openai', feature: 'translate', calls: 1, inputTokens: 1000, outputTokens: 200, cachedInputTokens: 400 });
    // 600 fresh × 0.15 + 400 cached × 0.075 + 200 out × 0.6, per million
    expect(row.costUsd).toBeCloseTo((600 * 0.15 + 400 * 0.075 + 200 * 0.6) / 1e6, 10);
    expect(usageFor(UNATTRIBUTED)).toEqual([]);
  });

  it('books a call outside any context on "unattributed"', () => {
    recordFromOpenAiBody('openai', { model: 'gpt-4o-mini', usage: { prompt_tokens: 10, completion_tokens: 1 } });
    expect(usageFor(UNATTRIBUTED)).toHaveLength(1);
  });

  it('adds Anthropic cache reads back into the input and prices writes separately', () => {
    withUsage({ serviceId: 'svc2', feature: 'summary' }, () => {
      recordAnthropicUsage('claude-haiku-4-5-20251001', { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 200 });
    });
    const [row] = usageFor('svc2');
    expect(row.inputTokens).toBe(1000);
    expect(row.cachedInputTokens).toBe(900);
    expect(row.costUsd).toBeCloseTo((100 * 1 + 900 * 0.1 + 200 * 1.25 + 50 * 5) / 1e6, 10);
  });

  it('names a transcription answer (it carries no model) and prices audio tokens', () => {
    withUsage({ serviceId: 'svc3', feature: 'asr' }, () => {
      recordFromOpenAiBody('openai', { text: 'hi', usage: { type: 'tokens', input_tokens: 1000, output_tokens: 20, input_token_details: { audio_tokens: 900, text_tokens: 100 } } });
    });
    const [row] = usageFor('svc3');
    expect(row.model).toBe('gpt-4o-transcribe');
    expect(row.costUsd).toBeCloseTo((100 * 2.5 + 900 * 6 + 20 * 10) / 1e6, 10);
  });

  it('ignores bodies without usage and never throws', () => {
    recordFromOpenAiBody('openai', { choices: [] });
    recordFromOpenAiBody('openai', null);
    recordFromOpenAiBody('openai', 'text');
    expect(usageFor(UNATTRIBUTED)).toEqual([]);
  });

  it('tells which services changed since the last flush, once each', () => {
    withUsage({ serviceId: 'a', feature: 'x' }, () => recordFromOpenAiBody('openai', { model: 'gpt-4o', usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    expect(takeDirtyServices()).toEqual(['a']);
    expect(takeDirtyServices()).toEqual([]);
  });
});

describe('totals and prices', () => {
  it('sums per provider, counts local calls as free and flags unknown prices', () => {
    withUsage({ serviceId: 's', feature: 'translate' }, () => {
      recordFromOpenAiBody('openai', { model: 'gpt-4o-mini', usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } });
      recordFromOpenAiBody('ollama', { model: 'qwen3', usage: { prompt_tokens: 5, completion_tokens: 5 } });
      recordFromOpenAiBody('openai', { model: 'some-future-model', usage: { prompt_tokens: 5, completion_tokens: 5 } });
    });
    const totals = totalsFor(usageFor('s'));
    expect(totals.openaiUsd).toBeCloseTo(0.15, 6);
    expect(totals.ollamaCalls).toBe(1);
    expect(totals.incomplete).toBe(true);
  });

  it('matches dated model names to their family, longest prefix first', () => {
    expect(priceFor('gpt-4o-mini-2024-07-18')?.input).toBe(0.15);
    expect(priceFor('gpt-4o-2024-08-06')?.input).toBe(2.5);
    expect(priceFor('gpt-4o-transcribe')?.audioInput).toBe(6);
    expect(priceFor('nope')).toBeNull();
    expect(estimateCostUsd({ provider: 'openai', model: 'whisper-1', inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, audioInputTokens: 0, audioSeconds: 120 })).toBeCloseTo(0.012, 6);
  });
});

describe('meteredFetch', () => {
  it('books the usage of a JSON answer and hands the SDK an untouched response', async () => {
    const body = { model: 'gpt-4o-mini', usage: { prompt_tokens: 10, completion_tokens: 2 } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })));
    const res = await withUsage({ serviceId: 'svcF', feature: 'translate' }, () => meteredFetch('openai')('https://example.test/v1/chat/completions'));
    expect(await res.json()).toEqual(body);
    await new Promise(r => setTimeout(r, 0));
    expect(usageFor('svcF')).toHaveLength(1);
  });

  it('books nothing for an error answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{}}', { status: 429, headers: { 'content-type': 'application/json' } })));
    const res = await meteredFetch('openai')('https://example.test');
    expect(res.status).toBe(429);
    await new Promise(r => setTimeout(r, 0));
    expect(usageFor(UNATTRIBUTED)).toEqual([]);
  });
});
