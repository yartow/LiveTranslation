// Sarvam's translation API, for eval:listener only (the app has no Sarvam provider). It takes plain text:
// no prompt, context or glossary. https://docs.sarvam.ai/api-reference/text/translate-text

import type { ExtraListenerLang } from '../../server/lib/listener-lang';

const CODES: Partial<Record<ExtraListenerLang, string>> = { hi: 'hi-IN', ta: 'ta-IN' };
/** Longest input per request. */
const LIMITS: Record<string, number> = { 'sarvam-translate:v1': 2000, 'mayura:v1': 1000 };
const INR_PER_1000_CHARS = 2;
/** A rough rate, only so the cost column can be compared with the others. */
const INR_PER_USD = 90;

export const sarvamCostUsd = (chars: number): number => (chars / 1000) * INR_PER_1000_CHARS / INR_PER_USD;

/** Pieces of at most `max` characters, cut after a line or sentence where possible, else at a space. */
export function splitForLimit(text: string, max: number): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    const ends = Array.from(head.matchAll(/\n|[.!?…]["'”’]?\s/g), m => m.index! + m[0].length).filter(i => i <= max);
    const cut = ends.pop() ?? (head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') + 1 : max);
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  pieces.push(rest);
  return pieces;
}

async function request(input: string, target: string, model: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch('https://api.sarvam.ai/translate', {
      method: 'POST',
      headers: { 'api-subscription-key': process.env.SARVAM_API_KEY ?? '', 'content-type': 'application/json' },
      body: JSON.stringify({ input, source_language_code: 'en-IN', target_language_code: target, model }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => response.statusText);
      if (attempt < 4 && (response.status === 429 || response.status >= 500)) {
        await new Promise(r => setTimeout(r, 15_000 * attempt));
        continue;
      }
      throw new Error(`Sarvam API error ${response.status}: ${body.slice(0, 300)}`);
    }
    const data = await response.json() as { translated_text?: string };
    if (!data.translated_text) throw new Error('Sarvam returned no translation');
    return data.translated_text;
  }
}

export async function sarvamTranslate(text: string, lang: ExtraListenerLang, model = 'sarvam-translate:v1'): Promise<string> {
  const target = CODES[lang];
  if (!target) throw new Error(`Sarvam: no language code for "${lang}"`);
  const out: string[] = [];
  for (const piece of splitForLimit(text, LIMITS[model] ?? 1000)) {
    const translated = await request(piece.trim(), target, model);
    out.push(translated.trim() + (piece.endsWith('\n') ? '\n' : ' '));
  }
  return out.join('').trim();
}
