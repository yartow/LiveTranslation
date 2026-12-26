// What to tell the operator when a model provider refuses or fails a call: WHO (OpenAI / Anthropic / the local
// model), and WHY (bad key, out of credit, real rate limit, timeout). A bare "Rate limit exceeded" hid the
// difference between a busy minute and an empty prepaid balance — both are an HTTP 429.
//
// The full error stays in the server log; only a short, secret-free reason reaches the page.

export type ProviderName = 'openai' | 'claude' | 'ollama' | 'whisper' | 'unknown';
export type ProviderErrorKind = 'auth' | 'quota' | 'rate' | 'timeout' | 'network' | 'other';

export interface DescribedProviderError {
  kind: ProviderErrorKind;
  /** Shown to the operator, e.g. "OpenAI: out of credit — check billing at platform.openai.com". */
  message: string;
}

const LABEL: Record<ProviderName, string> = {
  openai: 'OpenAI', whisper: 'OpenAI', claude: 'Anthropic', ollama: 'Ollama (local)', unknown: 'The model provider',
};
const BILLING_HINT: Record<ProviderName, string> = {
  openai: 'check billing at platform.openai.com',
  whisper: 'check billing at platform.openai.com',
  claude: 'check Plans & Billing at console.anthropic.com',
  ollama: '',
  unknown: 'check the provider\'s billing page',
};

/** The HTTP status of an SDK error (`status`) or of our own Anthropic error ("Anthropic API error 429: …"). */
function statusOf(error: Error): number | undefined {
  const status = (error as { status?: unknown }).status;
  if (typeof status === 'number') return status;
  const m = /\b(?:error|status)\s+(\d{3})\b/i.exec(error.message);
  return m ? Number(m[1]) : undefined;
}

/** Strips anything shaped like an API key and keeps one short line of the provider's own wording. */
export function shortReason(raw: string, max = 140): string {
  let text = raw;
  // Anthropic's body is JSON: {"type":"error","error":{"type":"…","message":"…"}} — keep just the message.
  const json = /\{[\s\S]*\}/.exec(raw);
  if (json) {
    try {
      const parsed = JSON.parse(json[0]);
      const inner = parsed?.error?.message ?? parsed?.message;
      if (typeof inner === 'string') text = inner;
    } catch { /* keep the raw text */ }
  }
  text = text
    .replace(/\b(?:sk|sk-ant|key)[-_][A-Za-z0-9_-]{8,}/g, '[key]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function describeProviderError(error: unknown, provider: ProviderName = 'unknown'): DescribedProviderError {
  const who = LABEL[provider];
  if (!(error instanceof Error)) return { kind: 'other', message: `${who}: unknown error` };
  // The SDKs report an abort (our own time limit) as a plain Error: "Request was aborted."
  if (error.name === 'AbortError' || error.name === 'TimeoutError' || /request was aborted/i.test(error.message)) {
    return { kind: 'timeout', message: `${who}: no answer in time` };
  }
  const msg = error.message;
  const lower = msg.toLowerCase();
  const status = statusOf(error);
  const code = String((error as { code?: unknown }).code ?? '').toLowerCase();
  const type = String((error as { type?: unknown }).type ?? '').toLowerCase();

  if (status === 401 || status === 403 || lower.includes('api key') || lower.includes('authentication') || lower.includes('no anthropic api key') || lower.includes('missing credentials')) {
    return { kind: 'auth', message: `${who}: API key missing or invalid` };
  }
  // Out of credit looks like a 429 on OpenAI (insufficient_quota) and a 400 on Anthropic ("credit balance is too low").
  if (code === 'insufficient_quota' || type === 'insufficient_quota' || lower.includes('insufficient_quota')
      || lower.includes('exceeded your current quota') || lower.includes('credit balance')) {
    const hint = BILLING_HINT[provider];
    return { kind: 'quota', message: `${who}: out of credit or over the spending limit${hint ? ` — ${hint}` : ''}` };
  }
  if (status === 429 || lower.includes('rate limit') || lower.includes('rate_limit')) {
    return { kind: 'rate', message: `${who}: rate limit (429) — wait a minute, then retry` };
  }
  if (status !== undefined && status >= 500) {
    return { kind: 'other', message: `${who}: service problem (${status}) — try again shortly` };
  }
  if (lower.includes('econnrefused') || lower.includes('fetch failed') || lower.includes('connection error') || lower.includes('enotfound')) {
    return { kind: 'network', message: `${who}: cannot connect${provider === 'ollama' ? ' — is Ollama running?' : ' — check the internet connection'}` };
  }
  const reason = shortReason(msg);
  return { kind: 'other', message: reason ? `${who}: ${reason}` : `${who}: request failed` };
}
