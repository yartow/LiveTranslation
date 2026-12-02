// Counts what each service costs in model calls: tokens per provider/model/feature, grouped by the page's
// service id (the sermon page's session id), so the Stats dialog and the stats database can say what one service
// used. Nothing is metered per call site: OpenAI/Ollama calls go through `meteredFetch` (the SDK clients are built
// with it) and Anthropic's `postAnthropicMessage` calls `recordAnthropicUsage`; the service id and the feature
// ("translate", "summary", "asr", …) come from an AsyncLocalStorage context set at the entry points
// (routes, chunk pipeline, listener hub). A call outside any context is booked on service "unattributed".
//
// Totals are cumulative since the server started; the stats database stores absolute snapshots (so a repeated
// flush is harmless). Metering must never break a call: everything here swallows its own errors.

import { AsyncLocalStorage } from 'async_hooks';
import { estimateCostUsd } from './llm/prices';

export type MeteredProvider = 'openai' | 'anthropic' | 'ollama';

export interface UsageContext {
  serviceId: string;
  /** What the call was for: translate | summary | analysis | asr | listener | other. */
  feature: string;
}

export const UNATTRIBUTED = 'unattributed';
const SERVICE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A client-supplied service id, or "unattributed" when missing or malformed. */
export function cleanServiceId(value: unknown): string {
  return typeof value === 'string' && SERVICE_ID.test(value) ? value : UNATTRIBUTED;
}

const als = new AsyncLocalStorage<UsageContext>();

export function withUsage<T>(ctx: UsageContext, fn: () => T): T {
  return als.run({ serviceId: cleanServiceId(ctx.serviceId), feature: ctx.feature }, fn);
}

export function currentUsageContext(): UsageContext {
  return als.getStore() ?? { serviceId: UNATTRIBUTED, feature: 'other' };
}

/** The service the phones' language translations are booked on: set by the operator's `config` message. */
let listenerServiceId = UNATTRIBUTED;
export function setListenerServiceId(id: unknown): void { listenerServiceId = cleanServiceId(id); }
export function getListenerServiceId(): string { return listenerServiceId; }

export interface UsageRow {
  serviceId: string;
  provider: MeteredProvider;
  model: string;
  feature: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  audioInputTokens: number;
  audioSeconds: number;
  /** Estimated USD (list prices, see llm/prices.ts); null when the model's price is unknown. */
  costUsd: number | null;
}

const rows = new Map<string, UsageRow>();
const MAX_ROWS = 5000;

export interface UsageDelta {
  provider: MeteredProvider;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  audioInputTokens?: number;
  audioSeconds?: number;
}

export function recordUsage(delta: UsageDelta, ctx: UsageContext = currentUsageContext()): void {
  try {
    const model = (delta.model || 'unknown').slice(0, 80);
    const key = [ctx.serviceId, delta.provider, model, ctx.feature].join('|');
    let row = rows.get(key);
    if (!row) {
      if (rows.size >= MAX_ROWS) return;
      row = {
        serviceId: ctx.serviceId, provider: delta.provider, model, feature: ctx.feature, calls: 0,
        inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, audioInputTokens: 0, audioSeconds: 0, costUsd: 0,
      };
      rows.set(key, row);
    }
    row.calls += 1;
    row.inputTokens += delta.inputTokens ?? 0;
    row.outputTokens += delta.outputTokens ?? 0;
    row.cachedInputTokens += delta.cachedInputTokens ?? 0;
    row.cacheWriteTokens += delta.cacheWriteTokens ?? 0;
    row.audioInputTokens += delta.audioInputTokens ?? 0;
    row.audioSeconds += delta.audioSeconds ?? 0;
    row.costUsd = estimateCostUsd(row);
    dirty.add(row.serviceId);
  } catch { /* metering is a side channel */ }
}

/** Anthropic's `usage` object from a /v1/messages answer (input excludes cache reads/writes, which are separate). */
export function recordAnthropicUsage(model: string, usage: unknown, ctx?: UsageContext): void {
  const u = usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined;
  if (!u) return;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  recordUsage({
    provider: 'anthropic', model,
    // cost.ts expects inputTokens to include the cached ones (OpenAI's convention): add them back.
    inputTokens: (u.input_tokens ?? 0) + cacheRead,
    outputTokens: u.output_tokens ?? 0,
    cachedInputTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
  }, ctx);
}

/** Reads the usage block of an OpenAI-style JSON answer (chat completions, audio transcriptions). */
export function recordFromOpenAiBody(provider: 'openai' | 'ollama', body: unknown, ctx?: UsageContext): void {
  const b = body as {
    model?: string;
    usage?: {
      prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number;
      type?: string; seconds?: number;
      prompt_tokens_details?: { cached_tokens?: number };
      input_token_details?: { audio_tokens?: number; text_tokens?: number };
    };
    duration?: number;
  } | null;
  if (!b || typeof b !== 'object' || !b.usage) return;
  const u = b.usage;
  recordUsage({
    provider,
    // A transcription answer carries no model name: tokens with an audio part come from gpt-4o-transcribe,
    // a duration from whisper-1 (the only two models this app asks).
    model: b.model || (u.input_token_details ? 'gpt-4o-transcribe' : u.type === 'duration' ? 'whisper-1' : 'unknown'),
    inputTokens: u.prompt_tokens ?? u.input_tokens ?? 0,
    outputTokens: u.completion_tokens ?? u.output_tokens ?? 0,
    cachedInputTokens: u.prompt_tokens_details?.cached_tokens ?? 0,
    audioInputTokens: u.input_token_details?.audio_tokens ?? 0,
    audioSeconds: u.type === 'duration' ? (u.seconds ?? 0) : 0,
  }, ctx);
}

/**
 * A fetch for the OpenAI SDK that books each JSON answer's usage block. The answer is read from a clone, after
 * the SDK already has it, so a metering failure can never change a result. The context is read when the request
 * STARTS (the clone is read later, outside the caller's async context).
 */
export function meteredFetch(provider: 'openai' | 'ollama'): typeof fetch {
  return async (input, init) => {
    const ctx = currentUsageContext();
    const response = await fetch(input, init);
    try {
      if (response.ok && (response.headers.get('content-type') || '').includes('json')) {
        response.clone().json().then(body => recordFromOpenAiBody(provider, body, ctx), () => {});
      }
    } catch { /* ignore */ }
    return response;
  };
}

// Services whose totals changed since the last flush (the stats database persists them).
const dirty = new Set<string>();

export function usageFor(serviceId: string): UsageRow[] {
  return Array.from(rows.values()).filter(r => r.serviceId === serviceId).map(r => ({ ...r }));
}

/** The service ids changed since the last call, each returned once. */
export function takeDirtyServices(): string[] {
  const ids = Array.from(dirty);
  dirty.clear();
  return ids;
}

export interface UsageTotals {
  openaiUsd: number | null;
  anthropicUsd: number | null;
  ollamaCalls: number;
  openaiTokens: number;
  anthropicTokens: number;
  /** True when some call had no known price: the dollar figures are then a lower bound. */
  incomplete: boolean;
}

export function totalsFor(usage: UsageRow[]): UsageTotals {
  const t: UsageTotals = { openaiUsd: 0, anthropicUsd: 0, ollamaCalls: 0, openaiTokens: 0, anthropicTokens: 0, incomplete: false };
  for (const r of usage) {
    const tokens = r.inputTokens + r.outputTokens;
    if (r.provider === 'ollama') { t.ollamaCalls += r.calls; continue; }
    if (r.costUsd === null) t.incomplete = true;
    if (r.provider === 'openai') { t.openaiTokens += tokens; t.openaiUsd = (t.openaiUsd ?? 0) + (r.costUsd ?? 0); }
    if (r.provider === 'anthropic') { t.anthropicTokens += tokens; t.anthropicUsd = (t.anthropicUsd ?? 0) + (r.costUsd ?? 0); }
  }
  return t;
}

/** Test hook: forget everything. */
export function resetUsageForTests(): void { rows.clear(); dirty.clear(); listenerServiceId = UNATTRIBUTED; }
