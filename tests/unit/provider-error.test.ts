import { describe, it, expect } from 'vitest';
import { describeProviderError, shortReason } from '../../server/lib/llm/provider-error';

const withStatus = (message: string, status: number, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, ...extra });

describe('describeProviderError', () => {
  it('tells a real OpenAI rate limit from an empty balance (both are HTTP 429)', () => {
    const rate = describeProviderError(withStatus('429 Rate limit reached for gpt-4o-mini', 429), 'openai');
    expect(rate.kind).toBe('rate');
    expect(rate.message).toMatch(/^OpenAI: rate limit/);

    const quota = describeProviderError(withStatus('429 You exceeded your current quota', 429, { code: 'insufficient_quota' }), 'openai');
    expect(quota.kind).toBe('quota');
    expect(quota.message).toMatch(/^OpenAI: out of credit/);
    expect(quota.message).toContain('platform.openai.com');
  });

  it('reads Anthropic errors thrown by postAnthropicMessage', () => {
    const credit = describeProviderError(
      new Error('Anthropic API error 400: {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}'),
      'claude',
    );
    expect(credit.kind).toBe('quota');
    expect(credit.message).toContain('console.anthropic.com');

    const rate = describeProviderError(withStatus('Anthropic API error 429: {"type":"error"}', 429), 'claude');
    expect(rate.kind).toBe('rate');
    expect(rate.message).toMatch(/^Anthropic: rate limit/);

    // status only in the text (an older error without the status field)
    expect(describeProviderError(new Error('Anthropic API error 429: slow down'), 'claude').kind).toBe('rate');
  });

  it('classifies keys, timeouts, outages and unreachable servers', () => {
    expect(describeProviderError(withStatus('401 Incorrect API key provided', 401), 'openai').kind).toBe('auth');
    expect(describeProviderError(new Error('No Anthropic API key provided. Add one in Settings.'), 'claude').kind).toBe('auth');
    expect(describeProviderError(Object.assign(new Error('x'), { name: 'TimeoutError' }), 'openai').kind).toBe('timeout');
    expect(describeProviderError(withStatus('Bad gateway', 502), 'openai').message).toContain('502');
    const ollama = describeProviderError(new Error('connect ECONNREFUSED 127.0.0.1:11434'), 'ollama');
    expect(ollama.kind).toBe('network');
    expect(ollama.message).toContain('Ollama');
  });

  it('keeps other errors short and never shows a key', () => {
    const msg = describeProviderError(new Error('boom sk-proj-abcdefghijklmnop1234 happened'), 'openai').message;
    expect(msg).toContain('OpenAI:');
    expect(msg).not.toContain('abcdefghijklmnop1234');
    expect(shortReason('x'.repeat(500)).length).toBeLessThanOrEqual(140);
  });
});
