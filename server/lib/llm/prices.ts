// What a call costs, estimated from the token counts the providers report. These are LIST prices in USD per
// 1 million tokens, typed in by hand: they are an ESTIMATE for the Stats dialog, not an invoice — the provider's
// own usage page is the truth. Update PRICES_AS_OF with the table; a model not listed gets tokens but no cost.

export const PRICES_AS_OF = '2026-12-23';

export interface ModelPrice {
  /** USD per 1M input tokens (text). */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
  /** USD per 1M cached input tokens (OpenAI cached_tokens / Anthropic cache reads). Defaults to `input`. */
  cachedInput?: number;
  /** Anthropic only: USD per 1M tokens written to the prompt cache (1.25 × input). */
  cacheWrite?: number;
  /** USD per 1M audio input tokens (gpt-4o-transcribe). */
  audioInput?: number;
}

/** Longest matching prefix wins, so dated snapshots ("gpt-4o-mini-2024-07-18") find their family. */
const PRICES: Record<string, ModelPrice> = {
  'gpt-5.6-sol': { input: 5, output: 30, cachedInput: 0.5 },
  'gpt-6-luna': { input: 0.1, output: 0.5, cachedInput: 0.01 },
  'gpt-6.2-sol': { input: 2, output: 10, cachedInput: 0.1 },
  'gpt-6.1-terra': { input: 1, output: 5, cachedInput: 0.05 },
  'gpt-4o-mini-transcribe': { input: 1.25, output: 5, audioInput: 3 },
  'gpt-4o-transcribe': { input: 2.5, output: 10, audioInput: 6 },
  'gpt-4o-mini': { input: 0.15, output: 0.6, cachedInput: 0.075 },
  'gpt-4o': { input: 2.5, output: 10, cachedInput: 1.25 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6, cachedInput: 0.1 },
  'gpt-4.1': { input: 2, output: 8, cachedInput: 0.5 },
  'claude-opus-5-6': { input: 4, output: 20, cachedInput: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-6': { input: 2, output: 10, cachedInput: 0.1, cacheWrite: 2.5 },
  'claude-haiku-4-5': { input: 1, output: 5, cachedInput: 0.1, cacheWrite: 1.25 },
};

/** USD per minute of audio for whisper-1 style models whose answer carries a duration instead of tokens. */
export const AUDIO_PER_MINUTE: Record<string, number> = { 'whisper-1': 0.006 };

export function priceFor(model: string): ModelPrice | null {
  const m = model.toLowerCase();
  let best: string | null = null;
  for (const key of Object.keys(PRICES)) {
    if (m.startsWith(key) && (best === null || key.length > best.length)) best = key;
  }
  return best ? PRICES[best] : null;
}

export interface CostInput {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  audioInputTokens: number;
  audioSeconds: number;
}

/** Estimated USD, or null when the price of this model is unknown. A local model (Ollama) is free. */
export function estimateCostUsd(u: CostInput): number | null {
  if (u.provider === 'ollama') return 0;
  const perMinute = AUDIO_PER_MINUTE[u.model.toLowerCase()];
  if (perMinute !== undefined && u.audioSeconds > 0) return (u.audioSeconds / 60) * perMinute;
  const p = priceFor(u.model);
  if (!p) return null;
  const textIn = Math.max(0, u.inputTokens - u.cachedInputTokens - u.audioInputTokens);
  // OpenAI counts cached tokens inside prompt_tokens; Anthropic reports them separately, so its callers pass
  // inputTokens without them (see usage-meter's anthropic recorder) and this subtraction is a no-op there.
  return (
    textIn * p.input +
    u.cachedInputTokens * (p.cachedInput ?? p.input) +
    u.cacheWriteTokens * (p.cacheWrite ?? p.input) +
    u.audioInputTokens * (p.audioInput ?? p.input) +
    u.outputTokens * p.output
  ) / 1_000_000;
}
